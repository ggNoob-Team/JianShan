import { describe, expect, test } from "vitest";

import { readExifOrientation } from "./exif-orientation.js";
import {
  isAnimatedContainer,
  isWebp,
  readImageDimensions,
  sniffRasterMimeType,
} from "./image-dimensions.js";

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  new DataView(bytes.buffer).setUint32(16, width, false);
  new DataView(bytes.buffer).setUint32(20, height, false);
  return bytes;
}

function jpeg(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(11);
  bytes.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x08, 0x08]);
  const view = new DataView(bytes.buffer);
  view.setUint16(7, height, false);
  view.setUint16(9, width, false);
  return bytes;
}

function webpVp8x(width: number, height: number, flags = 0): Uint8Array {
  const bytes = new Uint8Array(30);
  bytes.set([0x52, 0x49, 0x46, 0x46, 0x16, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
  bytes.set([0x56, 0x50, 0x38, 0x58, 0x0a, 0x00, 0x00, 0x00, flags], 12);
  bytes[24] = (width - 1) & 0xff;
  bytes[25] = ((width - 1) >>> 8) & 0xff;
  bytes[26] = (width - 1) >>> 16;
  bytes[27] = (height - 1) & 0xff;
  bytes[28] = ((height - 1) >>> 8) & 0xff;
  bytes[29] = (height - 1) >>> 16;
  return bytes;
}

function exifTiff(orientation: number): Uint8Array {
  const bytes = new Uint8Array(32);
  bytes.set([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00]);
  bytes.set([0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00], 10);
  new DataView(bytes.buffer).setUint16(18, orientation, true);
  return bytes;
}

function jpegWithExif(orientation: number): Uint8Array {
  const tiff = exifTiff(orientation);
  const bytes = new Uint8Array(2 + 2 + 2 + 6 + tiff.length);
  bytes.set([0xff, 0xd8, 0xff, 0xe1]);
  new DataView(bytes.buffer).setUint16(4, 6 + tiff.length, false);
  bytes.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 6);
  bytes.set(tiff, 12);
  return bytes;
}

describe("synthetic raster header contracts", () => {
  test("reads PNG, JPEG, and animated WebP dimensions from headers only", () => {
    expect(readImageDimensions(png(640, 480))).toEqual({ width: 640, height: 480 });
    expect(readImageDimensions(jpeg(321, 123))).toEqual({ width: 321, height: 123 });
    expect(readImageDimensions(webpVp8x(4864, 2524))).toEqual({ width: 4864, height: 2524 });
    expect(isWebp(webpVp8x(1, 1))).toBe(true);
    expect(isAnimatedContainer(webpVp8x(10, 20, 0x02))).toBe(true);
    expect(isAnimatedContainer(webpVp8x(10, 20))).toBe(false);
  });

  test("sniffs supported raster MIME types and rejects truncated or invalid headers", () => {
    expect(sniffRasterMimeType(png(1, 1))).toBe("image/png");
    expect(sniffRasterMimeType(jpeg(1, 1))).toBe("image/jpeg");
    expect(sniffRasterMimeType(webpVp8x(1, 1))).toBe("image/webp");
    expect(sniffRasterMimeType(new Uint8Array([0x47, 0x49, 0x46, 0x38]))).toBe("image/gif");
    expect(sniffRasterMimeType(new Uint8Array([0x52, 0x49, 0x46, 0x46]))).toBeNull();
    expect(readImageDimensions(png(0, 20))).toBeNull();
    expect(readImageDimensions(png(20, 0))).toBeNull();
    expect(readImageDimensions(jpeg(1, 1).subarray(0, 6))).toBeNull();
    expect(isWebp(new Uint8Array([0x52, 0x49, 0x46, 0x46]))).toBe(false);
  });

  test("reads valid EXIF orientations and safely falls back for malformed or absent metadata", () => {
    for (let orientation = 1; orientation <= 8; orientation += 1) {
      expect(readExifOrientation(jpegWithExif(orientation))).toBe(orientation);
    }
    expect(readExifOrientation(new Uint8Array())).toBe(1);
    expect(readExifOrientation(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x01]))).toBe(1);
    expect(readExifOrientation(jpegWithExif(9))).toBe(1);
    expect(readExifOrientation(jpeg(20, 10))).toBe(1);
  });
});
