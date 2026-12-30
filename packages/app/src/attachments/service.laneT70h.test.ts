import { afterEach, describe, expect, it } from "vitest";
import type { AttachmentMetadata, AttachmentStore, SaveAttachmentInput } from "./types";
import { __setAttachmentStoreForTests } from "./store";
import {
  deleteAttachments,
  encodeAttachmentsForSend,
  garbageCollectAttachments,
  persistAttachmentFromBlob,
  persistAttachmentFromDataUrl,
  persistAttachmentFromFileUri,
  releaseAttachmentPreviewUrl,
  resolveAttachmentPreviewUrl,
} from "./service";

function metadata(id: string): AttachmentMetadata {
  return {
    id,
    mimeType: "image/png",
    storageType: "web-indexeddb",
    storageKey: id,
    createdAt: 1,
  };
}

function storeFixture() {
  const saved: SaveAttachmentInput[] = [];
  const deleted: string[] = [];
  const garbageCollected: string[][] = [];
  const store: AttachmentStore = {
    storageType: "web-indexeddb",
    async save(input) {
      saved.push(input);
      return metadata(input.id ?? `generated-${saved.length}`);
    },
    async encodeBase64({ attachment }) {
      if (attachment.id === "bad") throw new Error("corrupt attachment");
      return `encoded:${attachment.id}`;
    },
    async resolvePreviewUrl({ attachment }) {
      return `blob:${attachment.id}`;
    },
    async releasePreviewUrl({ url }) {
      deleted.push(`release:${url}`);
    },
    async delete({ attachment }) {
      if (attachment.id === "bad") throw new Error("delete failed");
      deleted.push(attachment.id);
    },
    async garbageCollect({ referencedIds }) {
      garbageCollected.push([...referencedIds].sort());
    },
    async readBytes() {
      return new Uint8Array();
    },
  };
  return { store, saved, deleted, garbageCollected };
}

describe("attachment service lane T behavior", () => {
  afterEach(() => {
    __setAttachmentStoreForTests(null);
  });

  it("routes blob, data URL, and file URI persistence through the store", async () => {
    const fixture = storeFixture();
    __setAttachmentStoreForTests(fixture.store);
    await persistAttachmentFromBlob({
      id: "blob",
      blob: new Blob(["bytes"], { type: "image/png" }),
    });
    await persistAttachmentFromDataUrl({ id: "data", dataUrl: "data:image/png;base64,AA==" });
    await persistAttachmentFromFileUri({ id: "file", uri: "file:///tmp/capture.png" });
    expect(fixture.saved.map((input) => input.source)).toEqual([
      { kind: "blob", blob: expect.any(Blob) },
      { kind: "data_url", dataUrl: "data:image/png;base64,AA==" },
      { kind: "file_uri", uri: "file:///tmp/capture.png" },
    ]);
  });

  it("filters failed encodes, releases preview URLs, and tolerates failed deletes", async () => {
    const fixture = storeFixture();
    __setAttachmentStoreForTests(fixture.store);
    const good = metadata("good");
    const bad = metadata("bad");
    await expect(encodeAttachmentsForSend([good, bad])).resolves.toEqual([
      { data: "encoded:good", mimeType: "image/png" },
    ]);
    await expect(resolveAttachmentPreviewUrl(good)).resolves.toBe("blob:good");
    await releaseAttachmentPreviewUrl({ attachment: good, url: "blob:good" });
    expect(fixture.deleted).toContain("release:blob:good");
    await expect(deleteAttachments([good, bad])).resolves.toBeUndefined();
    expect(fixture.deleted).toContain("good");
    expect(fixture.deleted).not.toContain("bad");
  });

  it("keeps an attachment persisted during garbage collection in the GC reference set", async () => {
    const fixture = storeFixture();
    let releaseSave: () => void = () => undefined;
    let saveStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      saveStarted = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    fixture.store.save = async (input) => {
      saveStarted();
      await gate;
      return metadata(input.id ?? "during-gc");
    };
    __setAttachmentStoreForTests(fixture.store);
    const persist = persistAttachmentFromBlob({ id: "during-gc", blob: new Blob(["x"]) });
    await started;
    const collect = garbageCollectAttachments({ referencedIds: new Set(["already-kept"]) });
    releaseSave();
    await Promise.all([persist, collect]);
    expect(fixture.garbageCollected).toEqual([["already-kept", "during-gc"]]);
  });
});
