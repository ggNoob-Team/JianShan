import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import {
  ProviderCatalogCache,
  type PersistedProviderCatalogEntry,
} from "./provider-catalog-cache.js";

const homes: string[] = [];

function entry(fetchedAt: string, modelId: string): PersistedProviderCatalogEntry {
  return {
    fetchedAt,
    binaryFingerprint: `fingerprint-${modelId}`,
    catalog: {
      models: [
        {
          provider: "synthetic",
          id: modelId,
          label: modelId,
          isSelectable: true,
        },
      ],
      modes: [
        {
          id: "code",
          label: "Code",
        },
      ],
      defaultModeId: "code",
    },
  };
}

async function createCachePath(): Promise<string> {
  const home = await createTempDir("paseo-provider-catalog-cache-upstream-as-wave243-", {
    cleanup: "manual",
  });
  homes.push(home);
  return join(home, "catalog-cache.json");
}

afterEach(async () => {
  for (const home of homes.splice(0).toReversed()) await removeTempDir(home);
});

describe("provider catalog cache persistence and recovery", () => {
  test("writes scoped provider/key entries, clones values, and reloads them", async () => {
    const filePath = await createCachePath();
    const cache = new ProviderCatalogCache(filePath, createTestLogger());
    const original = entry("2026-12-30T00:00:00.000Z", "model-a");

    cache.set("provider-a", "binary-a", original);
    original.catalog.models[0]!.label = "mutated after set";
    await cache.flush();

    const reopened = new ProviderCatalogCache(filePath, createTestLogger());
    await expect(reopened.get("provider-a", "binary-a")).resolves.toEqual(
      entry("2026-12-30T00:00:00.000Z", "model-a"),
    );
    await expect(reopened.get("provider-a", "other-key")).resolves.toBeUndefined();
    await expect(reopened.get("provider-b", "binary-a")).resolves.toBeUndefined();

    const fetched = await reopened.get("provider-a", "binary-a");
    expect(fetched).toEqual(entry("2026-12-30T00:00:00.000Z", "model-a"));
    fetched!.catalog.models[0]!.label = "mutated after get";
    await expect(reopened.get("provider-a", "binary-a")).resolves.toEqual(
      entry("2026-12-30T00:00:00.000Z", "model-a"),
    );
  });

  test("deletes one provider idempotently and preserves other provider scopes", async () => {
    const filePath = await createCachePath();
    const cache = new ProviderCatalogCache(filePath, createTestLogger());
    cache.set("provider-a", "key-a", entry("2026-12-30T00:00:00.000Z", "model-a"));
    cache.set("provider-b", "key-b", entry("2026-12-30T00:01:00.000Z", "model-b"));
    await cache.flush();

    cache.deleteProvider("provider-a");
    cache.deleteProvider("provider-a");
    await cache.flush();

    const reopened = new ProviderCatalogCache(filePath, createTestLogger());
    await expect(reopened.get("provider-a", "key-a")).resolves.toBeUndefined();
    await expect(reopened.get("provider-b", "key-b")).resolves.toEqual(
      entry("2026-12-30T00:01:00.000Z", "model-b"),
    );
  });

  test("recovers from invalid persisted JSON and from a failed atomic write", async () => {
    const filePath = await createCachePath();
    await writeFile(filePath, "not-json", "utf8");
    const invalid = new ProviderCatalogCache(filePath, createTestLogger());
    await expect(invalid.get("provider-a", "key")).resolves.toBeUndefined();

    invalid.set("provider-a", "key", entry("2026-12-30T00:00:00.000Z", "model-a"));
    await invalid.flush();
    const validPayload = await readFile(filePath, "utf8");
    expect(validPayload).toContain('"version": 1');

    const failedPath = join(filePath, "cannot-be-a-directory");
    const failed = new ProviderCatalogCache(failedPath, createTestLogger());
    failed.set("provider-b", "key", entry("2026-12-30T00:02:00.000Z", "model-b"));
    await failed.flush();
    await expect(failed.get("provider-b", "key")).resolves.toEqual(
      entry("2026-12-30T00:02:00.000Z", "model-b"),
    );
  });
});
