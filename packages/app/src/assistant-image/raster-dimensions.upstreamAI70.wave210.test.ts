import type { ConditionalFileReadResult } from "@getpaseo/client/internal/daemon-client";
import { describe, expect, it } from "vitest";
import type { AttachmentMetadata } from "@/attachments/types";
import {
  createWorkspaceFileCache,
  type WorkspaceFileCache,
} from "@/attachments/workspace-file-cache";
import {
  createAssistantImageFileAcquisition,
  createWorkspaceImageReadCoordinator,
  type AssistantImageFileAcquisitionPort,
} from "./file-acquisition";
import { computeSampledByteFingerprint, parseRasterImageDimensions } from "./raster-dimensions";

function makePng(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(45);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13, false);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  bytes.set([0x49, 0x45, 0x4e, 0x44], 37);
  return bytes;
}

function makeOffsetPng(width: number, height: number): Uint8Array {
  const buffer = new ArrayBuffer(49);
  const bytes = new Uint8Array(buffer, 4, 45);
  bytes.set(makePng(width, height));
  return bytes;
}

function makeJpeg(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xe0,
    0x00,
    0x04,
    0x00,
    0x00,
    0xff,
    0xc2,
    0x00,
    0x11,
    0x08,
    (height >>> 8) & 0xff,
    height & 0xff,
    (width >>> 8) & 0xff,
    width & 0xff,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0xff,
    0xd9,
  ]);
}

function makeWebpVp8(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(30);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  new DataView(bytes.buffer).setUint32(4, 22, true);
  bytes.set([0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20], 8);
  bytes.set([0x9d, 0x01, 0x2a], 23);
  new DataView(bytes.buffer).setUint16(26, width, true);
  new DataView(bytes.buffer).setUint16(28, height, true);
  return bytes;
}

function makeWebpVp8l(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(30);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  new DataView(bytes.buffer).setUint32(4, 22, true);
  bytes.set([0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c], 8);
  bytes[20] = 0x2f;
  const packed = (width - 1) | ((height - 1) << 14);
  new DataView(bytes.buffer).setUint32(21, packed, true);
  return bytes;
}

function makeMemoryAcquisitionPort(initialBytes: Uint8Array, initialRevision = "rev-1") {
  let bytes = initialBytes;
  let revision = initialRevision;
  let readFailure: Error | null = null;
  let persistFailure: Error | null = null;
  const reads: Array<{ path: string; ifRevision?: string }> = [];
  const attachments = new Map<string, AttachmentMetadata>();

  const port: AssistantImageFileAcquisitionPort = {
    async readFileConditional(_cwd, path, options): Promise<ConditionalFileReadResult> {
      reads.push({ path, ifRevision: options?.ifRevision });
      if (readFailure) throw readFailure;
      if (options?.ifRevision === revision) {
        return {
          status: "not_modified",
          path,
          mime: "image/png",
          size: bytes.byteLength,
          kind: "image",
          modifiedAt: "2027-01-01T00:00:00.000Z",
          revision,
        };
      }
      return {
        status: "modified",
        path,
        mime: "image/png",
        size: bytes.byteLength,
        kind: "image",
        modifiedAt: "2027-01-01T00:00:00.000Z",
        revision,
        bytes,
      };
    },
    async findAttachment(input) {
      return attachments.get(input.id) ?? null;
    },
    async persist(input) {
      if (persistFailure) throw persistFailure;
      const attachment = {
        id: input.id,
        mimeType: input.mimeType,
        storageType: "web-indexeddb" as const,
        storageKey: `memory/${input.id}`,
        fileName: input.fileName,
        byteSize: input.bytes.byteLength,
        createdAt: 1,
      } satisfies AttachmentMetadata;
      attachments.set(attachment.id, attachment);
      return attachment;
    },
  };

  return {
    port,
    reads,
    attachments,
    setBytes(next: Uint8Array, nextRevision: string) {
      bytes = next;
      revision = nextRevision;
    },
    failNextRead(error: Error) {
      readFailure = error;
    },
    recoverRead() {
      readFailure = null;
    },
    failNextPersist(error: Error) {
      persistFailure = error;
    },
    recoverPersist() {
      persistFailure = null;
    },
  };
}

function memoryFileCache(): WorkspaceFileCache {
  const values = new Map<string, string>();
  return createWorkspaceFileCache({
    persistDelayMs: 0,
    storage: {
      async getItem(key: string) {
        return values.get(key) ?? null;
      },
      async setItem(key: string, value: string) {
        values.set(key, value);
      },
    },
  });
}

describe("assistant image raster and acquisition upstream AI70 Wave210", () => {
  it("reads uncommon raster headers and honors typed-array byte offsets", () => {
    expect(parseRasterImageDimensions(makeOffsetPng(17, 9))).toEqual({ width: 17, height: 9 });
    expect(parseRasterImageDimensions(makeJpeg(321, 123))).toEqual({ width: 321, height: 123 });
    expect(parseRasterImageDimensions(makeWebpVp8(640, 360))).toEqual({ width: 640, height: 360 });
    expect(parseRasterImageDimensions(makeWebpVp8l(640, 360))).toEqual({ width: 640, height: 360 });

    const zeroPng = makePng(0, 20);
    expect(parseRasterImageDimensions(zeroPng)).toBeNull();
    expect(
      parseRasterImageDimensions(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x37, 0x61])),
    ).toBeNull();
    expect(
      parseRasterImageDimensions(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0])),
    ).toBeNull();
  });

  it("fingerprints every byte in short inputs and samples head, middle, and tail in long inputs", () => {
    const exactShort = new Uint8Array(192).fill(4);
    const changedShort = exactShort.slice();
    changedShort[191] = 5;
    expect(computeSampledByteFingerprint(exactShort)).not.toBe(
      computeSampledByteFingerprint(changedShort),
    );

    const long = new Uint8Array(193).fill(4);
    const changedHead = long.slice();
    const changedMiddle = long.slice();
    const changedTail = long.slice();
    changedHead[0] = 5;
    changedMiddle[64] = 5;
    changedTail[192] = 5;
    const baseline = computeSampledByteFingerprint(long);
    expect(computeSampledByteFingerprint(changedHead)).not.toBe(baseline);
    expect(computeSampledByteFingerprint(changedMiddle)).not.toBe(baseline);
    expect(computeSampledByteFingerprint(changedTail)).not.toBe(baseline);
    expect(computeSampledByteFingerprint(long)).toBe(baseline);
  });

  it("persists image bytes with a filename and reports malformed image bytes as not pre-decoded", async () => {
    const memory = makeMemoryAcquisitionPort(new Uint8Array([1, 2, 3]), "bad-rev");
    const acquisition = createAssistantImageFileAcquisition({
      port: memory.port,
      resolution: { kind: "file_rpc", cwd: "/memory/repo", path: "nested/photo.png" },
      serverId: "server-1",
      occurrenceKey: "agent:message:bad-image",
      unavailableMessage: "Image unavailable",
      coordinator: createWorkspaceImageReadCoordinator(),
      fileCache: memoryFileCache(),
    });

    const result = await acquisition?.locate();
    expect(result?.preDecoded).toBe(false);
    expect(result?.attachment.fileName).toBe("photo.png");
    expect(result?.attachment.byteSize).toBe(3);
    expect(memory.reads).toEqual([{ path: "nested/photo.png" }]);
  });

  it("evicts a failed read and succeeds on the next in-memory retry", async () => {
    const memory = makeMemoryAcquisitionPort(makePng(20, 10));
    const coordinator = createWorkspaceImageReadCoordinator();
    const common = {
      port: memory.port,
      resolution: { kind: "file_rpc" as const, cwd: "/memory/repo", path: "retry.png" },
      serverId: "server-1",
      unavailableMessage: "Image unavailable",
      coordinator,
      fileCache: memoryFileCache(),
    };
    const acquisition = createAssistantImageFileAcquisition({
      ...common,
      occurrenceKey: "agent:message:first",
    });
    memory.failNextRead(new Error("temporary read failure"));
    await expect(acquisition?.locate()).rejects.toThrow("temporary read failure");

    memory.recoverRead();
    const retry = createAssistantImageFileAcquisition({
      ...common,
      occurrenceKey: "agent:message:retry",
    });
    await expect(retry?.locate()).resolves.toMatchObject({
      preDecoded: true,
      attachment: { mimeType: "image/png", fileName: "retry.png" },
    });
    expect(memory.reads).toHaveLength(2);
  });

  it("rejects non-image daemon results and recovers after a persist failure", async () => {
    const memory = makeMemoryAcquisitionPort(makePng(8, 6));
    const nonImagePort: AssistantImageFileAcquisitionPort = {
      ...memory.port,
      async readFileConditional() {
        return {
          status: "modified",
          kind: "text",
          path: "notes.txt",
          mime: "text/plain",
          size: 5,
          modifiedAt: "2027-01-01T00:00:00.000Z",
          bytes: new Uint8Array([1, 2, 3, 4, 5]),
        };
      },
    };
    const nonImage = createAssistantImageFileAcquisition({
      port: nonImagePort,
      resolution: { kind: "file_rpc", cwd: "/memory/repo", path: "notes.txt" },
      serverId: "server-1",
      occurrenceKey: "agent:message:text",
      unavailableMessage: "Image unavailable",
      coordinator: createWorkspaceImageReadCoordinator(),
      fileCache: memoryFileCache(),
    });
    await expect(nonImage?.locate()).rejects.toThrow("Image unavailable");

    const coordinator = createWorkspaceImageReadCoordinator();
    const common = {
      port: memory.port,
      resolution: { kind: "file_rpc" as const, cwd: "/memory/repo", path: "persist.png" },
      serverId: "server-1",
      unavailableMessage: "Image unavailable",
      coordinator,
      fileCache: memoryFileCache(),
    };
    memory.failNextPersist(new Error("temporary persistence failure"));
    const first = createAssistantImageFileAcquisition({ ...common, occurrenceKey: "first" });
    await expect(first?.locate()).rejects.toThrow("temporary persistence failure");
    memory.recoverPersist();
    const retry = createAssistantImageFileAcquisition({ ...common, occurrenceKey: "retry" });
    await expect(retry?.locate()).resolves.toMatchObject({ preDecoded: true });
  });

  it("falls back to an unconditional read when a cached attachment is missing", async () => {
    const memory = makeMemoryAcquisitionPort(makePng(16, 12));
    const cache = memoryFileCache();
    const coordinator = createWorkspaceImageReadCoordinator();
    const common = {
      port: memory.port,
      resolution: { kind: "file_rpc" as const, cwd: "/memory/repo", path: "conditional.png" },
      serverId: "server-1",
      unavailableMessage: "Image unavailable",
      coordinator,
      fileCache: cache,
    };
    const first = createAssistantImageFileAcquisition({ ...common, occurrenceKey: "first" });
    await first?.locate();
    memory.attachments.clear();
    const retry = createAssistantImageFileAcquisition({ ...common, occurrenceKey: "retry" });
    await expect(retry?.locate()).resolves.toMatchObject({ preDecoded: true });
    expect(memory.reads).toEqual([{ path: "conditional.png" }, { path: "conditional.png" }]);
  });
});
