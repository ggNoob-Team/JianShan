import { afterAll, afterEach, expect, it, vi } from "vitest";
import { indexedDB as fakeIndexedDb } from "fake-indexeddb";
import { createHostPluginClientBundleStore } from "./index.web";
import { sha256Hex } from "./sha256";

vi.hoisted(async () => {
  const { indexedDB, IDBKeyRange } = await import("fake-indexeddb");
  vi.stubGlobal("indexedDB", indexedDB);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});

afterAll(() => vi.unstubAllGlobals());

afterEach(() => {
  vi.restoreAllMocks();
});

it("recovers from a failed IndexedDB open and shares the recovered record across instances", async () => {
  const first = createHostPluginClientBundleStore("wave247-open-recovery");
  const openFailure = vi.spyOn(fakeIndexedDb, "open").mockImplementationOnce(() => {
    throw new Error("temporary IndexedDB failure");
  });

  await expect(first.load()).rejects.toThrow("temporary IndexedDB failure");
  expect(openFailure).toHaveBeenCalledTimes(1);
  openFailure.mockRestore();

  const bundle = {
    id: "recovered",
    clientBundle: "recovered bundle",
    clientBundleHash: await sha256Hex("recovered bundle"),
  };
  await first.replace([bundle]);

  const second = createHostPluginClientBundleStore("wave247-open-recovery");
  expect(await second.load()).toEqual([bundle]);
  await first.replace([]);
  expect(await second.load()).toEqual([]);
});
