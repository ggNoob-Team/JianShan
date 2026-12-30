import { describe, expect, it } from "vitest";
import { createClientIdResolver, type ClientIdStorage } from "./client-id";

interface MemoryStorage extends ClientIdStorage {
  values: Map<string, string>;
  getCalls: string[];
  setCalls: Array<{ key: string; value: string }>;
  failNextSet: boolean;
}

function memoryStorage(initial: Record<string, string> = {}): MemoryStorage {
  const storage: MemoryStorage = {
    values: new Map(Object.entries(initial)),
    getCalls: [],
    setCalls: [],
    failNextSet: false,
    async getItem(key) {
      storage.getCalls.push(key);
      return storage.values.get(key) ?? null;
    },
    async setItem(key, value) {
      storage.setCalls.push({ key, value });
      if (storage.failNextSet) {
        storage.failNextSet = false;
        throw new Error("synthetic storage write failure");
      }
      storage.values.set(key, value);
    },
    async removeItem(key) {
      storage.values.delete(key);
    },
  };
  return storage;
}

describe("clientIdResolver Wave276 memory lifecycle", () => {
  it("deduplicates concurrent reads and writes behind one generated id", async () => {
    const storage = memoryStorage();
    let releaseRead: (() => void) | undefined;
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const originalGetItem = storage.getItem.bind(storage);
    storage.getItem = async (key) => {
      await readGate;
      return originalGetItem(key);
    };
    let uuidCalls = 0;
    const resolver = createClientIdResolver({
      storage,
      generateUuid: () => {
        uuidCalls += 1;
        return "memory-sequence-1";
      },
    });

    const first = resolver.getOrCreate();
    const second = resolver.getOrCreate();
    releaseRead?.();
    const values = await Promise.all([first, second]);

    expect(values).toEqual(["cid_memory-sequence-1", "cid_memory-sequence-1"]);
    expect(uuidCalls).toBe(1);
    expect(storage.setCalls).toEqual([
      { key: "@paseo:client-id-v1", value: "cid_memory-sequence-1" },
    ]);
  });

  it("trims a stored value and keeps the normalized value cached without rewriting storage", async () => {
    const storage = memoryStorage({ "@paseo:client-id-v1": "  cid_stored  " });
    const resolver = createClientIdResolver({
      storage,
      generateUuid: () => {
        throw new Error("generation must not run for a stored id");
      },
    });

    expect(await resolver.getOrCreate()).toBe("cid_stored");
    expect(await resolver.getOrCreate()).toBe("cid_stored");
    expect(storage.getCalls).toEqual(["@paseo:client-id-v1"]);
    expect(storage.setCalls).toEqual([]);
  });

  it("clears an in-flight failure so the next call can persist a fresh id", async () => {
    const storage = memoryStorage();
    storage.failNextSet = true;
    let uuidCalls = 0;
    const resolver = createClientIdResolver({
      storage,
      generateUuid: () => `retry-${++uuidCalls}`,
    });

    await expect(resolver.getOrCreate()).rejects.toThrow("synthetic storage write failure");
    expect(storage.values.size).toBe(0);
    await expect(resolver.getOrCreate()).resolves.toBe("cid_retry-2");
    expect(storage.setCalls).toEqual([
      { key: "@paseo:client-id-v1", value: "cid_retry-1" },
      { key: "@paseo:client-id-v1", value: "cid_retry-2" },
    ]);
  });

  it("isolates custom storage keys across independent resolvers", async () => {
    const storage = memoryStorage();
    let sequence = 0;
    const first = createClientIdResolver({
      storage,
      storageKey: "memory:first",
      generateUuid: () => `first-${++sequence}`,
    });
    const second = createClientIdResolver({
      storage,
      storageKey: "memory:second",
      generateUuid: () => `second-${++sequence}`,
    });

    await expect(first.getOrCreate()).resolves.toBe("cid_first-1");
    await expect(second.getOrCreate()).resolves.toBe("cid_second-2");
    expect(storage.values).toEqual(
      new Map([
        ["memory:first", "cid_first-1"],
        ["memory:second", "cid_second-2"],
      ]),
    );
  });
});
