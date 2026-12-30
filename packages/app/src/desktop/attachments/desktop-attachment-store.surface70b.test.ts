import { describe, expect, it } from "vitest";
import { createDesktopAttachmentStore } from "./desktop-attachment-store";
import { createFakeDesktopAttachmentBridge } from "./test-utils/fake-desktop-attachment-bridge";

describe("desktop attachment store recovery boundaries", () => {
  it("infers a file name and keeps its source extension for a file URI", async () => {
    const fake = createFakeDesktopAttachmentBridge();
    const store = createDesktopAttachmentStore(fake.bridge);

    const attachment = await store.save({
      id: "att-path",
      source: { kind: "file_uri", uri: "file:///Users/test/Desktop/report.custom" },
    });

    expect(fake.savedEntries).toEqual([
      {
        attachmentId: "att-path",
        path: "/managed/att-path.custom",
        byteSize: 4,
        extension: ".custom",
        source: { kind: "copy", sourcePath: "/Users/test/Desktop/report.custom" },
      },
    ]);
    expect(attachment.fileName).toBe("report.custom");
    expect(attachment.mimeType).toBe("image/jpeg");
  });

  it("prefers an explicit file name extension over the MIME fallback for bytes", async () => {
    const fake = createFakeDesktopAttachmentBridge();
    const store = createDesktopAttachmentStore(fake.bridge);

    const attachment = await store.save({
      id: "att-bytes",
      mimeType: "application/octet-stream",
      fileName: "payload.data",
      source: { kind: "bytes", bytes: new Uint8Array([1, 2, 3]) },
    });

    expect(fake.savedEntries).toEqual([
      {
        attachmentId: "att-bytes",
        path: "/managed/att-bytes.data",
        byteSize: 3,
        extension: ".data",
        source: { kind: "bytes", bytes: new Uint8Array([1, 2, 3]) },
      },
    ]);
    expect(attachment).toMatchObject({
      id: "att-bytes",
      mimeType: "application/octet-stream",
      fileName: "payload.data",
      storageKey: "/managed/att-bytes.data",
    });
  });

  it("uses the image MIME extension when a data URL has no file name", async () => {
    const fake = createFakeDesktopAttachmentBridge();
    const store = createDesktopAttachmentStore(fake.bridge);

    await store.save({
      id: "att-data",
      source: { kind: "data_url", dataUrl: "data:image/webp;base64,AAECAw==" },
    });

    expect(fake.savedEntries).toEqual([
      {
        attachmentId: "att-data",
        path: "/managed/att-data.webp",
        byteSize: 4,
        extension: ".webp",
        source: { kind: "base64", base64: "AAECAw==" },
      },
    ]);
  });

  it("rejects malformed data URLs before touching the desktop bridge", async () => {
    const fake = createFakeDesktopAttachmentBridge();
    const store = createDesktopAttachmentStore(fake.bridge);

    await expect(
      store.save({
        id: "att-invalid",
        source: { kind: "data_url", dataUrl: "data:image/png,not-base64" },
      }),
    ).rejects.toThrow("not base64 encoded");
    expect(fake.savedEntries).toEqual([]);
  });

  it("rejects non-desktop metadata for all desktop-only operations", async () => {
    const fake = createFakeDesktopAttachmentBridge();
    const store = createDesktopAttachmentStore(fake.bridge);
    const attachment = {
      id: "att-web",
      mimeType: "image/png",
      storageType: "web-indexeddb" as const,
      storageKey: "indexed-key",
      createdAt: 1,
    };

    await expect(store.encodeBase64({ attachment })).rejects.toThrow(
      "Unsupported desktop attachment storage type 'web-indexeddb'.",
    );
    await expect(store.resolvePreviewUrl({ attachment })).rejects.toThrow(
      "Unsupported desktop attachment storage type 'web-indexeddb'.",
    );
    await expect(store.releasePreviewUrl?.({ attachment, url: "blob:unused" })).rejects.toThrow(
      "Unsupported desktop attachment storage type 'web-indexeddb'.",
    );
    await expect(store.delete({ attachment })).rejects.toThrow(
      "Unsupported desktop attachment storage type 'web-indexeddb'.",
    );
    expect(fake.readBase64Calls).toEqual([]);
    expect(fake.deletedPaths).toEqual([]);
  });
});
