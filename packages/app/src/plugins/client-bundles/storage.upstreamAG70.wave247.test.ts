import { afterAll, expect, it, vi } from "vitest";
import { createPluginClientBundleStore, type PluginBundleFiles } from "./store";
import { createHostPluginClientBundleStore } from "./index.web";
import { sha256Hex } from "./sha256";

vi.hoisted(async () => {
  const { indexedDB, IDBKeyRange } = await import("fake-indexeddb");
  vi.stubGlobal("indexedDB", indexedDB);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});

afterAll(() => vi.unstubAllGlobals());

interface Bundle {
  id: string;
  clientBundle: string;
  clientBundleHash: string;
}

class MemoryBundleFiles implements PluginBundleFiles {
  readonly contents = new Map<string, string>();
  failNextWrite = false;

  async list(): Promise<string[]> {
    return [...this.contents.keys()];
  }

  async read(name: string): Promise<string> {
    const contents = this.contents.get(name);
    if (contents === undefined) throw new Error("Missing bundle");
    return contents;
  }

  async writeAtomic(name: string, contents: string): Promise<void> {
    if (this.failNextWrite) {
      this.failNextWrite = false;
      throw new Error("Storage unavailable");
    }
    this.contents.set(name, contents);
  }

  async remove(name: string): Promise<void> {
    this.contents.delete(name);
  }
}

async function bundle(id: string, clientBundle: string): Promise<Bundle> {
  return { id, clientBundle, clientBundleHash: await sha256Hex(clientBundle) };
}

it("isolates host IndexedDB records and replaces an old bundle version", async () => {
  const hostA = createHostPluginClientBundleStore("wave247-host-a");
  const hostB = createHostPluginClientBundleStore("wave247-host-b");
  const first = await bundle("shared", "first version");
  const second = await bundle("shared", "second version");
  const other = await bundle("shared", "other host");

  try {
    await hostA.replace([first]);
    await hostB.replace([other]);
    expect(await createHostPluginClientBundleStore("wave247-host-a").load()).toEqual([first]);
    expect(await createHostPluginClientBundleStore("wave247-host-b").load()).toEqual([other]);

    await hostA.replace([second]);
    expect(await hostA.load()).toEqual([second]);
    expect(await hostB.load()).toEqual([other]);
  } finally {
    await hostA.replace([]);
    await hostB.replace([]);
  }
});

it("recovers a failed atomic write without exposing the failed version", async () => {
  const files = new MemoryBundleFiles();
  const previous = await bundle("plugin", "previous");
  const next = await bundle("plugin", "next");
  const store = createPluginClientBundleStore(files, sha256Hex);
  await store.replace([previous]);

  files.failNextWrite = true;
  await expect(store.replace([next])).rejects.toThrow("Storage unavailable");
  expect(await createPluginClientBundleStore(files, sha256Hex).load()).toEqual([previous]);

  await store.replace([next]);
  expect(await createPluginClientBundleStore(files, sha256Hex).load()).toEqual([next]);
});

it("cleans malformed, corrupt, and stale records while retaining only verified bundles", async () => {
  const files = new MemoryBundleFiles();
  const valid = await bundle("valid", "good code");
  const stale = await bundle("stale", "old code");
  const validName = `${encodeURIComponent(valid.id)}.${valid.clientBundleHash}.js`;
  const staleName = `${encodeURIComponent(stale.id)}.${stale.clientBundleHash}.js`;
  files.contents.set(validName, "tampered code");
  files.contents.set(staleName, stale.clientBundle);
  files.contents.set("not-a-bundle.js", "ignored");

  const store = createPluginClientBundleStore(files, sha256Hex);
  expect(await store.load()).toEqual([stale]);
  await store.replace([valid]);

  expect(await store.load()).toEqual([valid]);
  expect([...files.contents.keys()]).toEqual([validName]);
});
