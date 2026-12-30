import { describe, expect, test, vi } from "vitest";

import { createTestLogger } from "../../test-utils/test-logger.js";

const photonState = vi.hoisted(() => ({
  failDecode: false,
  frees: 0,
  resizes: [] as Array<[number, number]>,
}));

vi.mock("@silvia-odwyer/photon-node", () => {
  class PhotonImage {
    private width: number;
    private height: number;

    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
    }

    static new_from_byteslice(input: Uint8Array): PhotonImage {
      if (photonState.failDecode) throw new Error("synthetic decoder failure");
      const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
      return new PhotonImage(view.getUint32(16, false), view.getUint32(20, false));
    }

    get_width(): number {
      return this.width;
    }

    get_height(): number {
      return this.height;
    }

    resize(width: number, height: number): void {
      this.width = width;
      this.height = height;
      photonState.resizes.push([width, height]);
    }

    get_bytes(): Uint8Array {
      return new Uint8Array(6);
    }

    get_bytes_jpeg(_quality: number): Uint8Array {
      return new Uint8Array(6);
    }

    get_raw_pixels(): Uint8Array {
      return new Uint8Array(this.width * this.height * 4);
    }

    free(): void {
      photonState.frees += 1;
    }
  }

  return {
    default: {
      PhotonImage,
      SamplingFilter: { Lanczos3: "Lanczos3" },
      resize(image: PhotonImage, width: number, height: number): PhotonImage {
        const scaled = new PhotonImage(width, height);
        photonState.resizes.push([width, height]);
        image.free();
        return scaled;
      },
    },
  };
});

import {
  ImageDecodeError,
  ImageTooLargeError,
  MAX_IMAGES_PER_PROMPT,
  TooManyImagesError,
  preprocessImage,
  preprocessImages,
} from "./preprocess-image.js";

function pngHeader(width: number, height: number): string {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return Buffer.from(bytes).toString("base64");
}

function gifHeader(width: number, height: number): string {
  const bytes = new Uint8Array(13);
  bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
  const view = new DataView(bytes.buffer);
  view.setUint16(6, width, true);
  view.setUint16(8, height, true);
  return Buffer.from(bytes).toString("base64");
}

function resetPhoton(): void {
  photonState.failDecode = false;
  photonState.frees = 0;
  photonState.resizes.length = 0;
}

describe("preprocess image public boundaries", () => {
  test("keeps passthrough images and processes batches without unnecessary decoding", async () => {
    resetPhoton();
    const image = { data: gifHeader(800, 600), mimeType: "image/gif" };
    await expect(preprocessImages({ images: undefined })).resolves.toBeUndefined();
    await expect(preprocessImages({ images: [] })).resolves.toEqual([]);
    await expect(preprocessImages({ images: [image, image] })).resolves.toEqual([image, image]);
    expect(photonState.frees).toBe(0);
    await expect(
      preprocessImages({
        images: Array.from({ length: MAX_IMAGES_PER_PROMPT + 1 }, () => image),
      }),
    ).rejects.toBeInstanceOf(TooManyImagesError);
  });

  test("uses the supplied size ceiling, logs the clamp, and releases decoded resources", async () => {
    resetPhoton();
    const logger = createTestLogger();
    const warn = vi.spyOn(logger, "warn");
    const info = vi.spyOn(logger, "info");
    const image = { data: pngHeader(3000, 1000), mimeType: "image/png" };
    const result = await preprocessImage({
      image,
      limits: { maxDimension: 1000, maxBytes: 1_000 },
      logger,
    });

    expect(result.mimeType).toBe("image/png");
    expect(result.data).not.toBe(image.data);
    expect(photonState.resizes).toEqual([[1000, 333]]);
    expect(photonState.frees).toBe(3);
    expect(warn).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledTimes(1);
  });

  test("reports decoder failure, then recovers, while animated oversize remains rejected", async () => {
    resetPhoton();
    const image = { data: pngHeader(3000, 1000), mimeType: "image/png" };
    photonState.failDecode = true;
    await expect(
      preprocessImage({ image, limits: { maxDimension: 1000, maxBytes: 1_000 } }),
    ).rejects.toMatchObject({
      name: "ImageDecodeError",
      mimeType: "image/png",
      width: 3000,
      height: 1000,
    } satisfies Partial<ImageDecodeError>);

    photonState.failDecode = false;
    await expect(
      preprocessImage({ image, limits: { maxDimension: 1000, maxBytes: 1_000 } }),
    ).resolves.toMatchObject({ mimeType: "image/png" });
    await expect(
      preprocessImage({
        image: { data: gifHeader(3000, 1000), mimeType: "image/gif" },
        limits: { maxDimension: 1000, maxBytes: 1_000 },
      }),
    ).rejects.toMatchObject({ name: "ImageTooLargeError" } satisfies Partial<ImageTooLargeError>);
  });
});
