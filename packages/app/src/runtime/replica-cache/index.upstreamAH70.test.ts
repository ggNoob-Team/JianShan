import { indexedDB as fakeIndexedDb } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReplicaCache, type CachedTimeline } from ".";
import type { StreamItem } from "@/types/stream";
import type {
  ReplicaHostIndex,
  ReplicaRow,
  ReplicaRowChanges,
  ReplicaRowKind,
  ReplicaRowStore,
} from "./row-store";

const LEGACY_DATABASE_NAME = "paseo-replica-cache";
const HOST_A = "host-a";
const HOST_B = "host-b";
const AGENT_ID = "agent-1";

class MemoryReplicaStore implements ReplicaRowStore {
  readonly rows = new Map<string, ReplicaRow>();
  failNextApply = false;

  private key(row: Pick<ReplicaRow, "serverId" | "kind" | "id">): string {
    return `${row.serverId}:${row.kind}:${row.id}`;
  }

  async open(): Promise<void> {}

  async read(
    serverId: string,
    kinds: readonly ReplicaRowKind[],
    ids?: readonly string[],
  ): Promise<ReplicaRow[]> {
    const acceptedKinds = new Set(kinds);
    const acceptedIds = ids ? new Set(ids) : undefined;
    return [...this.rows.values()].filter(
      (row) =>
        row.serverId === serverId &&
        acceptedKinds.has(row.kind) &&
        (acceptedIds === undefined || acceptedIds.has(row.id)),
    );
  }

  async readIndex(): Promise<ReplicaHostIndex[]> {
    const hosts = new Map<string, ReplicaHostIndex["rows"]>();
    for (const row of this.rows.values()) {
      const rows = hosts.get(row.serverId) ?? [];
      rows.push({
        serverId: row.serverId,
        kind: row.kind,
        id: row.id,
        bytes: new TextEncoder().encode(row.payload).byteLength,
      });
      hosts.set(row.serverId, rows);
    }
    return [...hosts].map(([serverId, rows]) => ({ serverId, rows }));
  }

  async apply(changes: ReplicaRowChanges): Promise<void> {
    if (this.failNextApply) {
      this.failNextApply = false;
      throw new Error("storage unavailable");
    }
    for (const key of changes.deletes) this.rows.delete(this.key(key));
    for (const row of changes.upserts) this.rows.set(this.key(row), row);
  }

  async deleteHost(serverId: string): Promise<void> {
    for (const [key, row] of this.rows) {
      if (row.serverId === serverId) this.rows.delete(key);
    }
  }

  async renameHost(oldServerId: string, newServerId: string): Promise<void> {
    const rows = [...this.rows.values()].filter((row) => row.serverId === oldServerId);
    for (const row of rows) {
      this.rows.delete(this.key(row));
      const renamed = { ...row, serverId: newServerId };
      this.rows.set(this.key(renamed), renamed);
    }
  }

  async clear(): Promise<void> {
    this.rows.clear();
  }
}

function timeline(
  text: string,
  epoch: string,
  range: CachedTimeline["range"] = { epoch, startSeq: 1, endSeq: 1 },
): CachedTimeline {
  const item: StreamItem = {
    kind: "assistant_message",
    id: `${epoch}-${text}`,
    text,
    timestamp: new Date("2026-12-29T00:00:00.000Z"),
    timelineCursor: { epoch, seq: 1, anchorSeq: 1 },
  };
  return { agentId: AGENT_ID, items: [item], range, hasOlder: range !== null };
}

function openCache(store: MemoryReplicaStore, hosts: readonly string[]): ReplicaCache {
  const cache = new ReplicaCache(store, { clearLegacyCache: async () => undefined });
  cache.setHosts(hosts);
  return cache;
}

beforeEach(() => vi.stubGlobal("indexedDB", fakeIndexedDb));
afterEach(() => vi.unstubAllGlobals());

function openLegacyDatabase(): Promise<{ database: IDBDatabase; oldVersion: number }> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(LEGACY_DATABASE_NAME, 1);
    let oldVersion = 1;
    request.addEventListener("upgradeneeded", (event) => {
      oldVersion = event.oldVersion;
      request.result.createObjectStore("key-value");
    });
    request.addEventListener("success", () => resolve({ database: request.result, oldVersion }));
    request.addEventListener("error", () => reject(request.error));
  });
}

describe("ReplicaCache upstream AH70 behavior", () => {
  it("keeps same agent ids isolated by host and restores both rows on a cold start", async () => {
    const store = new MemoryReplicaStore();
    const writer = openCache(store, [HOST_A, HOST_B]);
    writer.commitTimeline(HOST_A, AGENT_ID, timeline("from A", "epoch-a"));
    writer.commitTimeline(HOST_B, AGENT_ID, timeline("from B", "epoch-b"));
    await writer.flush();

    const coldStart = openCache(store, [HOST_A, HOST_B]);

    expect(await coldStart.readTimeline(HOST_A, AGENT_ID)).toEqual(timeline("from A", "epoch-a"));
    expect(await coldStart.readTimeline(HOST_B, AGENT_ID)).toEqual(timeline("from B", "epoch-b"));
  });

  it("does not restore coverage when cached items belong to a stale timeline epoch", async () => {
    const store = new MemoryReplicaStore();
    const writer = openCache(store, [HOST_A]);
    writer.commitTimeline(
      HOST_A,
      AGENT_ID,
      timeline("rewound", "epoch-new", { epoch: "epoch-old", startSeq: 1, endSeq: 1 }),
    );
    await writer.flush();

    const restored = await openCache(store, [HOST_A]).readTimeline(HOST_A, AGENT_ID);

    expect(restored).toEqual(timeline("rewound", "epoch-new", null));
  });

  it("keeps only the newest pending value after a failed write is retried", async () => {
    const store = new MemoryReplicaStore();
    const cache = openCache(store, [HOST_A]);
    store.failNextApply = true;
    cache.commitTimeline(HOST_A, AGENT_ID, timeline("superseded", "epoch-a"));

    await cache.flush();
    cache.commitTimeline(HOST_A, AGENT_ID, timeline("recovered", "epoch-b"));
    await cache.flush();

    const restored = await openCache(store, [HOST_A]).readTimeline(HOST_A, AGENT_ID);
    expect(restored).toEqual(timeline("recovered", "epoch-b"));
    expect(store.rows.size).toBe(1);
  });

  it("deletes the legacy database through the real cleanup during first cache use", async () => {
    const seeded = await openLegacyDatabase();
    seeded.database.close();

    const cache = new ReplicaCache(new MemoryReplicaStore());
    cache.setHosts([HOST_A]);
    await cache.readTimeline(HOST_A, AGENT_ID);

    const reopened = await openLegacyDatabase();
    expect(reopened.oldVersion).toBe(0);
    reopened.database.close();
  });
});
