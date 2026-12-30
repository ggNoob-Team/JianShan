import { createTempDir, removeTempDir } from "../test-utils/temp-dir.js";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { getImageDimensions, getProjectIcon } from "./project-icon.js";

const roots: string[] = [];

function png(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer);
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeTempDir(root)));
});

describe("project icon lane B70h", () => {
  test("parses supported image dimensions and rejects unknown formats", () => {
    expect(getImageDimensions(png(32, 32), "image/png")).toEqual({ width: 32, height: 32 });
    expect(getImageDimensions(Buffer.from("GIF89a\u0002\u0000\u0003\u0000"), "image/gif")).toEqual({
      width: 2,
      height: 3,
    });
    expect(getImageDimensions(Buffer.from("not-an-image"), "image/png")).toBeNull();
    expect(getImageDimensions(Buffer.from("not-an-image"), "application/octet-stream")).toBeNull();
  });

  test("returns square PNG data and rejects non-square or oversized icons", async () => {
    const root = await createTempDir("paseo-project-icon-b70h-");
    roots.push(root);
    await writeFile(path.join(root, "favicon.png"), png(16, 16));
    await expect(getProjectIcon(root)).resolves.toEqual({
      data: png(16, 16).toString("base64"),
      mimeType: "image/png",
    });

    await writeFile(path.join(root, "favicon.png"), png(16, 8));
    await expect(getProjectIcon(root)).resolves.toBeNull();
    await writeFile(path.join(root, "favicon.png"), Buffer.alloc(32 * 1024 + 1, 1));
    await expect(getProjectIcon(root)).resolves.toBeNull();
  });

  test("recovers from malformed and missing projects while respecting priority search", async () => {
    const root = await createTempDir("paseo-project-icon-recovery-b70h-");
    roots.push(root);
    await expect(getProjectIcon(path.join(root, "missing"))).resolves.toBeNull();
    await writeFile(path.join(root, "logo.svg"), '<svg viewBox="0 0 1 1"></svg>');
    await mkdir(path.join(root, "public"), { recursive: true });
    await writeFile(path.join(root, "public", "favicon.png"), png(8, 8));
    await expect(getProjectIcon(root)).resolves.toEqual({
      data: png(8, 8).toString("base64"),
      mimeType: "image/png",
    });
    await writeFile(path.join(root, "public", "favicon.png"), "malformed");
    await expect(getProjectIcon(root)).resolves.toEqual({
      data: Buffer.from('<svg viewBox="0 0 1 1"></svg>').toString("base64"),
      mimeType: "image/svg+xml",
    });
  });
});
