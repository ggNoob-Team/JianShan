import { describe, expect, it, vi } from "vitest";
import { MAX_FILE_UPLOAD_BYTES } from "@getpaseo/protocol/file-upload-limits";
import { type PickedFileAccess, selectedFileFromPickerAsset } from "./use-file-picker";

function fakeFiles(cachedSize: number) {
  const close = vi.fn();
  const reads: Array<[number | null, number]> = [];
  return {
    reads,
    close,
    size: vi.fn(() => cachedSize),
    open: vi.fn((_uri: string) => ({
      offset: 0,
      readBytes(length: number) {
        reads.push([this.offset, length]);
        return new Uint8Array(length);
      },
      close,
    })),
  };
}

function pick(input: { size: number | undefined; files: PickedFileAccess }) {
  return selectedFileFromPickerAsset({
    asset: {
      name: "video.mp4",
      mimeType: "video/mp4",
      size: input.size,
      uri: "file:///cache/video.mp4",
    },
    files: input.files,
  });
}

describe("native document picker files", () => {
  it("reports an oversized pick to upload validation without opening it", () => {
    const files = fakeFiles(0);
    expect(pick({ size: MAX_FILE_UPLOAD_BYTES + 1, files }).size).toBe(MAX_FILE_UPLOAD_BYTES + 1);
    expect(files.size).not.toHaveBeenCalled();
    expect(files.open).not.toHaveBeenCalled();
  });

  it.each([undefined, 0])("uses the cached size when the picker reports %s", (size) => {
    const files = fakeFiles(MAX_FILE_UPLOAD_BYTES + 1);
    expect(pick({ size, files }).size).toBe(MAX_FILE_UPLOAD_BYTES + 1);
    expect(files.size).toHaveBeenCalledWith("file:///cache/video.mp4");
    expect(files.open).not.toHaveBeenCalled();
  });

  it("reads bounded windows and reopens the cached copy after a probe", async () => {
    const files = fakeFiles(MAX_FILE_UPLOAD_BYTES);
    const file = pick({ size: undefined, files });
    expect(file.size).toBe(MAX_FILE_UPLOAD_BYTES);
    await file.readChunk(0, 1);
    await file.close();
    await file.close();
    await file.readChunk(0, 3);
    await file.readChunk(MAX_FILE_UPLOAD_BYTES - 2, 2);
    await file.close();
    expect(files.open).toHaveBeenCalledTimes(2);
    expect(files.open).toHaveBeenCalledWith("file:///cache/video.mp4");
    expect(files.reads).toEqual([
      [0, 1],
      [0, 3],
      [MAX_FILE_UPLOAD_BYTES - 2, 2],
    ]);
    expect(files.close).toHaveBeenCalledTimes(2);
  });
});
