import { describe, expect, it } from "vitest";
import { fileNameFromPath, readSelectedFileBytes, type SelectedFile } from "./selected-file";

function createSelectedFile(input: {
  fileName: string;
  size: number;
  chunks: Uint8Array[];
  close?: () => Promise<void>;
}): SelectedFile & { reads: Array<{ offset: number; length: number }> } {
  const reads: Array<{ offset: number; length: number }> = [];
  let chunkIndex = 0;
  return {
    fileName: input.fileName,
    mimeType: "application/octet-stream",
    size: input.size,
    reads,
    async readChunk(offset, length) {
      reads.push({ offset, length });
      const chunk = input.chunks[chunkIndex];
      chunkIndex += 1;
      if (!chunk) {
        return new Uint8Array();
      }
      return chunk;
    },
    close: input.close ?? (async () => {}),
  };
}

describe("selected file materialization", () => {
  it("reads a large file in bounded chunks and closes it after success", async () => {
    const first = new Uint8Array(1024 * 1024).fill(1);
    const second = new Uint8Array([2, 3, 4]);
    let closeCount = 0;
    const file = createSelectedFile({
      fileName: "bundle.bin",
      size: first.byteLength + second.byteLength,
      chunks: [first, second],
      close: async () => {
        closeCount += 1;
      },
    });

    const result = await readSelectedFileBytes(file);

    expect(result.byteLength).toBe(first.byteLength + second.byteLength);
    expect(result[0]).toBe(1);
    expect(Array.from(result.slice(-3))).toEqual([2, 3, 4]);
    expect(file.reads).toEqual([
      { offset: 0, length: 1024 * 1024 },
      { offset: 1024 * 1024, length: 3 },
    ]);
    expect(closeCount).toBe(1);
  });

  it("closes the source and reports a read failure when a chunk is short", async () => {
    let closeCount = 0;
    const file = createSelectedFile({
      fileName: "config.json",
      size: 4,
      chunks: [new Uint8Array([1, 2])],
      close: async () => {
        closeCount += 1;
      },
    });

    await expect(readSelectedFileBytes(file)).rejects.toThrow("Could not read config.json.");
    expect(closeCount).toBe(1);
    expect(file.reads).toEqual([{ offset: 0, length: 4 }]);
  });
});

describe("fileNameFromPath", () => {
  it.each([
    ["/Users/alice/notes.md", "notes.md"],
    ["C:\\Users\\alice\\notes.md", "notes.md"],
    ["/tmp/", "tmp"],
    ["", ""],
  ])("extracts the final non-empty path segment from %s", (path, expected) => {
    expect(fileNameFromPath(path)).toBe(expected);
  });
});
