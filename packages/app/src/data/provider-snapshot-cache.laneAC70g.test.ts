import { describe, expect, it } from "vitest";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { compactProviderSnapshot } from "@getpaseo/protocol/provider-snapshot-codec";
import type { GetProvidersSnapshotResponseMessage } from "@getpaseo/protocol/messages";
import { createProviderSnapshotCache, type ProviderSnapshotCache } from "./provider-snapshot-cache";

const CACHE_PREFIX = "@paseo/provider-snapshot/v2:";
const INDEX_KEY = "@paseo/provider-snapshot-index/v2";
const SERVER_ID = "offline-host";
const GENERATED_AT = "2026-10-01T00:00:00.000Z";

type SnapshotPayload = GetProvidersSnapshotResponseMessage["payload"];

function createStorage() {
  const values = new Map<string, string>();
  return {
    values,
    async getItem(key: string) {
      return values.get(key) ?? null;
    },
    async setItem(key: string, value: string) {
      values.set(key, value);
    },
    async removeItem(key: string) {
      values.delete(key);
    },
    async getAllKeys() {
      return [...values.keys()];
    },
    async multiGet(keys: readonly string[]) {
      return keys.map((key) => [key, values.get(key) ?? null] as const);
    },
    async multiRemove(keys: readonly string[]) {
      for (const key of keys) values.delete(key);
    },
  };
}

function bodyKey(serverId: string, hash: string): string {
  return `${CACHE_PREFIX}${JSON.stringify([serverId, "hash", hash])}`;
}

function cwdKey(serverId: string, cwd: string | null): string {
  return `${CACHE_PREFIX}${JSON.stringify([serverId, "cwd", cwd])}`;
}

function entries(label: string): ProviderSnapshotEntry[] {
  return [
    {
      provider: "pi",
      status: "ready",
      enabled: true,
      models: [
        {
          provider: "pi",
          id: label,
          label: `Model ${label}`,
          thinkingOptions: [{ id: "balanced", label: "Balanced", isDefault: true }],
          defaultThinkingOptionId: "balanced",
        },
      ],
    },
  ];
}

function compactEntries(label: string) {
  return compactProviderSnapshot(entries(label));
}

function snapshot(
  hash: string,
  label: string,
  overrides: Partial<SnapshotPayload> = {},
): SnapshotPayload {
  return {
    entries: [],
    generatedAt: GENERATED_AT,
    requestId: `request-${hash}`,
    snapshotHash: hash,
    compactSnapshot: compactEntries(label),
    ...overrides,
  };
}

function write(
  cache: ProviderSnapshotCache,
  input: { cwd: string | null; hash: string; label: string; generatedAt?: string },
): Promise<void> {
  return cache.write({
    serverId: SERVER_ID,
    cwd: input.cwd,
    hash: input.hash,
    generatedAt: input.generatedAt ?? GENERATED_AT,
    compactSnapshot: compactEntries(input.label),
  });
}

describe("provider snapshot cache offline recovery", () => {
  it("serves a persisted offline hit and reports a miss for an unknown not-modified hash", async () => {
    const storage = createStorage();
    const cache = createProviderSnapshotCache(storage);
    await write(cache, { cwd: "/workspace", hash: "cached-v1", label: "cached" });

    const restarted = createProviderSnapshotCache(storage);
    const hit = await restarted.materialize(
      SERVER_ID,
      snapshot("cached-v1", "unused", {
        entries: [],
        compactSnapshot: undefined,
        notModified: true,
        fetchedAt: { pi: "2026-10-01T01:00:00.000Z" },
      }),
    );

    expect(hit.snapshotHash).toBe("cached-v1");
    expect(hit.compactSnapshot).toEqual(compactEntries("cached"));
    expect(hit.entries).toEqual([
      {
        ...entries("cached")[0],
        fetchedAt: "2026-10-01T01:00:00.000Z",
      },
    ]);

    await expect(
      restarted.materialize(
        SERVER_ID,
        snapshot("missing-v9", "unused", {
          entries: [],
          compactSnapshot: undefined,
          notModified: true,
        }),
      ),
    ).rejects.toThrow("Daemon returned not-modified without a cached provider snapshot");
    expect(await restarted.readHash(SERVER_ID, "missing-v9")).toBeNull();
  });

  it("replaces a stale directory association and keeps only the current snapshot after restart", async () => {
    const storage = createStorage();
    const cache = createProviderSnapshotCache(storage);
    await write(cache, {
      cwd: "/workspace",
      hash: "snapshot-old",
      label: "old",
      generatedAt: "2026-09-30T00:00:00.000Z",
    });
    await write(cache, {
      cwd: "/workspace",
      hash: "snapshot-current",
      label: "current",
      generatedAt: "2026-10-01T00:00:00.000Z",
    });

    expect(await cache.read(SERVER_ID, "/workspace")).toMatchObject({
      hash: "snapshot-current",
      entries: entries("current"),
    });
    expect(await cache.readHash(SERVER_ID, "snapshot-old")).toMatchObject({
      hash: "snapshot-old",
      entries: entries("old"),
    });
    expect(storage.values.has(bodyKey(SERVER_ID, "snapshot-old"))).toBe(true);
    expect(storage.values.has(cwdKey(SERVER_ID, "/workspace"))).toBe(true);

    const restarted = createProviderSnapshotCache(storage);
    expect(await restarted.read(SERVER_ID, "/workspace")).toMatchObject({
      hash: "snapshot-current",
      generatedAt: "2026-10-01T00:00:00.000Z",
      entries: entries("current"),
    });
    expect(await restarted.readHash(SERVER_ID, "snapshot-old")).toMatchObject({
      hash: "snapshot-old",
      entries: entries("old"),
    });
  });

  it("discards an invalidated body and cleans its dangling association during persistence recovery", async () => {
    const storage = createStorage();
    const hash = "corrupt-thinking-reference";
    storage.values.set(
      bodyKey(SERVER_ID, hash),
      JSON.stringify({
        version: 2,
        hash,
        generatedAt: GENERATED_AT,
        compactSnapshot: {
          entries: [
            {
              provider: "pi",
              status: "ready",
              enabled: true,
              models: [{ id: "broken", label: "Broken", thinkingSet: 7 }],
            },
          ],
          thinkingSets: [],
        },
      }),
    );
    storage.values.set(
      cwdKey(SERVER_ID, "/workspace"),
      JSON.stringify({ version: 2, hash, generatedAt: GENERATED_AT }),
    );
    storage.values.set("@paseo/unrelated", "preserve-me");

    const restarted = createProviderSnapshotCache(storage);
    await expect(restarted.read(SERVER_ID, "/workspace")).resolves.toBeNull();

    expect(storage.values.has(bodyKey(SERVER_ID, hash))).toBe(false);
    expect(storage.values.has(cwdKey(SERVER_ID, "/workspace"))).toBe(false);
    expect(storage.values.get("@paseo/unrelated")).toBe("preserve-me");
    expect(storage.values.has(INDEX_KEY)).toBe(false);
  });

  it("recovers a fresh snapshot after external invalidation and ignores an aborted write", async () => {
    const storage = createStorage();
    const cache = createProviderSnapshotCache(storage);
    await write(cache, { cwd: "/workspace", hash: "before-reset", label: "before" });

    const aborted = new AbortController();
    aborted.abort();
    await cache.write({
      serverId: SERVER_ID,
      cwd: "/workspace",
      hash: "aborted",
      generatedAt: "2026-10-02T00:00:00.000Z",
      compactSnapshot: compactEntries("aborted"),
      signal: aborted.signal,
    });
    expect(await cache.read(SERVER_ID, "/workspace")).toMatchObject({ hash: "before-reset" });
    expect(await cache.readHash(SERVER_ID, "aborted")).toBeNull();

    storage.values.delete(bodyKey(SERVER_ID, "before-reset"));
    const recovered = createProviderSnapshotCache(storage);
    await expect(recovered.read(SERVER_ID, "/workspace")).resolves.toBeNull();
    expect(storage.values.has(cwdKey(SERVER_ID, "/workspace"))).toBe(false);

    await write(recovered, {
      cwd: "/workspace",
      hash: "after-reset",
      label: "after",
      generatedAt: "2026-10-03T00:00:00.000Z",
    });
    const finalCache = createProviderSnapshotCache(storage);
    expect(await finalCache.read(SERVER_ID, "/workspace")).toMatchObject({
      hash: "after-reset",
      entries: entries("after"),
    });
    expect([...storage.values.keys()].filter((key) => key.startsWith(CACHE_PREFIX))).toEqual([
      bodyKey(SERVER_ID, "after-reset"),
      cwdKey(SERVER_ID, "/workspace"),
    ]);
  });
});
