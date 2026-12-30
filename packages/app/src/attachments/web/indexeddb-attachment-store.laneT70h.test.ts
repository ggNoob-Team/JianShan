/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { indexedDB } from "fake-indexeddb";
import { Blob as NodeBlob } from "node:buffer";
import { createIndexedDbAttachmentStore } from "./indexeddb-attachment-store";

class FixtureFileReader extends EventTarget {
  result: string | ArrayBuffer | null = null;
  error: Error | null = null;

  readAsDataURL(blob: Blob): void {
    void blob
      .arrayBuffer()
      .then((buffer) => {
        let binary = "";
        for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte);
        this.result = `data:${blob.type};base64,${btoa(binary)}`;
        return this.dispatchEvent(new Event("load"));
      })
      .catch((error: unknown) => {
        this.error = error instanceof Error ? error : new Error(String(error));
        this.dispatchEvent(new Event("error"));
      });
  }
}

let createObjectUrl: ReturnType<typeof vi.fn>;
let revokeObjectUrl: ReturnType<typeof vi.fn>;

const attachment = {
  id: "lane-h-bytes",
  mimeType: "image/png",
  storageType: "web-indexeddb" as const,
  storageKey: "lane-h-bytes",
  fileName: "pixel.png",
  byteSize: 4,
  createdAt: 1,
};

beforeEach(() => {
  createObjectUrl = vi.fn(() => "blob:lane-h");
  revokeObjectUrl = vi.fn();
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: indexedDB });
  vi.stubGlobal("Blob", NodeBlob);
  vi.stubGlobal("FileReader", FixtureFileReader);
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectUrl });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectUrl });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "indexedDB");
  Reflect.deleteProperty(URL, "createObjectURL");
  Reflect.deleteProperty(URL, "revokeObjectURL");
  vi.unstubAllGlobals();
});

describe("IndexedDB attachment store lane T behavior", () => {
  it("round-trips byte attachments through metadata, base64, preview URLs, and deletion", async () => {
    const store = createIndexedDbAttachmentStore();
    const saved = await store.save({
      id: attachment.id,
      mimeType: attachment.mimeType,
      fileName: attachment.fileName,
      source: { kind: "bytes", bytes: new Uint8Array([0, 1, 2, 255]) },
    });
    expect(saved).toMatchObject({
      id: attachment.id,
      mimeType: attachment.mimeType,
      storageType: attachment.storageType,
      storageKey: attachment.storageKey,
      fileName: attachment.fileName,
      byteSize: attachment.byteSize,
    });
    expect(saved.createdAt).toBeGreaterThan(0);
    await expect(store.encodeBase64({ attachment: saved })).resolves.toBe("AAEC/w==");
    await expect(store.resolvePreviewUrl({ attachment: saved })).resolves.toBe("blob:lane-h");
    expect(createObjectUrl).toHaveBeenCalledOnce();
    if (!store.releasePreviewUrl) throw new Error("Attachment store must release preview URLs");
    await store.releasePreviewUrl({ attachment: saved, url: "blob:lane-h" });
    expect(revokeObjectUrl).toHaveBeenCalledWith("blob:lane-h");

    await store.delete({ attachment: saved });
    await expect(store.encodeBase64({ attachment: saved })).rejects.toThrow(
      "Attachment lane-h-bytes was not found in IndexedDB.",
    );
  });

  it("normalizes Blob and data URL MIME types while preserving binary bytes", async () => {
    const store = createIndexedDbAttachmentStore();
    const blobAttachment = await store.save({
      id: "lane-h-blob",
      mimeType: "image/jpeg",
      source: {
        kind: "blob",
        blob: new Blob([new Uint8Array([9, 8])], { type: "application/octet-stream" }),
      },
    });
    expect(blobAttachment.mimeType).toBe("image/jpeg");
    await expect(store.encodeBase64({ attachment: blobAttachment })).resolves.toBe("CQg=");

    const dataUrlAttachment = await store.save({
      id: "lane-h-data-url",
      source: { kind: "data_url", dataUrl: "data:image/png;base64,AQIDBA==" },
    });
    expect(dataUrlAttachment).toMatchObject({
      id: "lane-h-data-url",
      mimeType: "image/png",
      byteSize: 4,
    });
    await expect(store.encodeBase64({ attachment: dataUrlAttachment })).resolves.toBe("AQIDBA==");
  });

  it("garbage collects unreferenced records without removing retained records", async () => {
    const store = createIndexedDbAttachmentStore();
    const keep = await store.save({
      id: "lane-h-keep",
      source: { kind: "bytes", bytes: new Uint8Array([1]) },
    });
    const drop = await store.save({
      id: "lane-h-drop",
      source: { kind: "bytes", bytes: new Uint8Array([2]) },
    });
    await store.garbageCollect({ referencedIds: new Set([keep.id]) });
    await expect(store.encodeBase64({ attachment: keep })).resolves.toBe("AQ==");
    await expect(store.encodeBase64({ attachment: drop })).rejects.toThrow(
      "Attachment lane-h-drop was not found in IndexedDB.",
    );
  });
});
