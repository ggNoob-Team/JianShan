import { describe, expect, test } from "vitest";

import { createLocalFileAttachmentStore } from "./local-file-attachment-store";
import { createTestAttachmentFileSystem } from "./test-attachment-file-system";

function createStore(
  options: Pick<Parameters<typeof createLocalFileAttachmentStore>[0], "releasePreviewUrl"> = {},
) {
  const fileSystem = createTestAttachmentFileSystem();
  const store = createLocalFileAttachmentStore({
    storageType: "native-file",
    baseDirectoryName: "wave269-attachments",
    fileSystem,
    resolvePreviewUrl: async (attachment) => `preview://${attachment.id}`,
    ...options,
  });
  return { fileSystem, store };
}

describe("local file attachment store upstream boundaries", () => {
  test("writes, reads, previews, and deletes isolated byte attachments", async () => {
    const { fileSystem, store } = createStore();
    const saved = await store.save({
      id: "first",
      fileName: "photo.png",
      source: { kind: "bytes", bytes: new Uint8Array([1, 2, 3]) },
    });
    const other = await store.save({
      id: "second",
      fileName: "photo.png",
      source: { kind: "bytes", bytes: new Uint8Array([4, 5]) },
    });

    expect(saved.storageKey).toBe("/cache/wave269-attachments/first.png");
    expect(other.storageKey).toBe("/cache/wave269-attachments/second.png");
    await expect(store.readBytes({ attachment: saved })).resolves.toEqual(
      new Uint8Array([1, 2, 3]),
    );
    await expect(store.encodeBase64({ attachment: saved })).resolves.toBe("AQID");
    await expect(store.resolvePreviewUrl({ attachment: saved })).resolves.toBe("preview://first");

    await store.delete({ attachment: saved });
    await expect(store.find?.(saved)).resolves.toBeNull();
    await expect(store.find?.(other)).resolves.toMatchObject({ id: "second", byteSize: 2 });
    expect(fileSystem.files.has("file:///cache/wave269-attachments/second.png")).toBe(true);
  });

  test("retries after a write failure and does not confuse same-id files with other ids", async () => {
    const { fileSystem, store } = createStore();
    const originalWrite = fileSystem.writeBytes.bind(fileSystem);
    let fail = true;
    fileSystem.writeBytes = async (uri, bytes) => {
      if (fail) {
        fail = false;
        throw new Error("synthetic write failure");
      }
      await originalWrite(uri, bytes);
    };

    await expect(
      store.save({
        id: "retry",
        mimeType: "image/png",
        source: { kind: "bytes", bytes: new Uint8Array([7, 8]) },
      }),
    ).rejects.toThrow("synthetic write failure");
    const recovered = await store.save({
      id: "retry",
      mimeType: "image/png",
      source: { kind: "bytes", bytes: new Uint8Array([7, 8]) },
    });
    const different = await store.save({
      id: "different",
      mimeType: "image/png",
      source: { kind: "bytes", bytes: new Uint8Array([7, 8]) },
    });

    expect(recovered.byteSize).toBe(2);
    expect(different.storageKey).not.toBe(recovered.storageKey);
    expect(await store.readBytes({ attachment: recovered })).toEqual(new Uint8Array([7, 8]));
    expect(await store.readBytes({ attachment: different })).toEqual(new Uint8Array([7, 8]));
  });

  test("garbage collects only unreferenced files and releases preview resources", async () => {
    const releases: Array<{ id: string; url: string }> = [];
    const { fileSystem, store } = createStore({
      releasePreviewUrl: async ({ attachment, url }) => {
        releases.push({ id: attachment.id, url });
      },
    });
    const keep = await store.save({
      id: "keep",
      mimeType: "image/jpeg",
      source: { kind: "bytes", bytes: new Uint8Array([1]) },
    });
    const remove = await store.save({
      id: "remove",
      mimeType: "image/jpeg",
      source: { kind: "bytes", bytes: new Uint8Array([2]) },
    });

    await store.releasePreviewUrl?.({ attachment: remove, url: "preview://remove" });
    await store.garbageCollect({ referencedIds: new Set([keep.id]) });

    expect(fileSystem.files.has("file:///cache/wave269-attachments/keep.jpg")).toBe(true);
    expect(fileSystem.files.has("file:///cache/wave269-attachments/remove.jpg")).toBe(false);
    expect(releases).toEqual([{ id: "remove", url: "preview://remove" }]);
  });
});
