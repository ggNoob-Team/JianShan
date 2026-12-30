import { describe, expect, it } from "vitest";
import { decodeMarkdownImage, getMarkdownImageStatus } from "./image-decoding";
import { resolveMarkdownFileDirectory, resolveMarkdownPreviewImageSource } from "./image-source";

describe("Markdown image decoding and load status lane AA70", () => {
  it("resolves only when the decoder reports positive dimensions", async () => {
    const calls: Array<{ uri: string; width: number; height: number }> = [];

    await expect(
      decodeMarkdownImage("blob:preview", (uri, success) => {
        success(320, 180);
        calls.push({ uri, width: 320, height: 180 });
      }),
    ).resolves.toBe(true);
    expect(calls).toEqual([{ uri: "blob:preview", width: 320, height: 180 }]);
  });

  it.each([
    [0, 100],
    [100, 0],
    [-1, 100],
    [100, -1],
  ])("rejects an image with dimensions %i x %i", async (width, height) => {
    await expect(
      decodeMarkdownImage("data:image/png;base64,fixture", (_uri, success) => {
        success(width, height);
      }),
    ).rejects.toThrow("Image has no decodable dimensions");
  });

  it("preserves a decoder failure instead of converting it to a success", async () => {
    const failure = new Error("fixture decode failed");

    await expect(
      decodeMarkdownImage("https://example.test/image.png", (_uri, _success, fail) => {
        fail(failure);
      }),
    ).rejects.toBe(failure);
  });

  it.each([
    {
      name: "cannot acquire and has no URL",
      state: {
        canAcquire: false,
        url: undefined,
        acquisitionFailed: false,
        decodeFailed: false,
        decoded: false,
      },
      expected: "unavailable",
    },
    {
      name: "can acquire while the URL is still pending",
      state: {
        canAcquire: true,
        url: undefined,
        acquisitionFailed: false,
        decodeFailed: false,
        decoded: false,
      },
      expected: "pending",
    },
    {
      name: "has a URL that is still decoding",
      state: {
        canAcquire: false,
        url: "blob:preview",
        acquisitionFailed: false,
        decodeFailed: false,
        decoded: false,
      },
      expected: "pending",
    },
    {
      name: "has decoded successfully",
      state: {
        canAcquire: false,
        url: "blob:preview",
        acquisitionFailed: false,
        decodeFailed: false,
        decoded: true,
      },
      expected: "ready",
    },
    {
      name: "failed acquisition takes precedence over decoded data",
      state: {
        canAcquire: true,
        url: "blob:preview",
        acquisitionFailed: true,
        decodeFailed: false,
        decoded: true,
      },
      expected: "unavailable",
    },
  ])("classifies an image that $name", ({ state, expected }) => {
    expect(getMarkdownImageStatus(state)).toBe(expected);
  });
});

describe("Markdown image source identity lane AA70", () => {
  it("normalizes dot segments and trailing separators without changing a local identity", () => {
    expect(
      resolveMarkdownPreviewImageSource({
        source: "./assets/../assets/hero.png///?v=7#preview",
        markdownPath: "docs/guide.md",
        workspaceRoot: "/workspace/project/",
      }),
    ).toBe("/workspace/project/docs/assets/hero.png");
  });

  it("keeps a relative source literal when its markdown context is unavailable", () => {
    expect(
      resolveMarkdownPreviewImageSource({
        source: "images/%E2%98%85.png",
        markdownPath: "docs/guide.md",
      }),
    ).toBe("images/★.png");
    expect(
      resolveMarkdownFileDirectory({
        markdownPath: "docs/guide.md",
        workspaceRoot: "relative/workspace",
      }),
    ).toBeNull();
  });

  it("uses the correct parent for filesystem roots and preserves remote source identity", () => {
    expect(resolveMarkdownFileDirectory({ markdownPath: "/", workspaceRoot: "/workspace" })).toBe(
      "/",
    );
    expect(
      resolveMarkdownFileDirectory({ markdownPath: "C:\\", workspaceRoot: "C:\\workspace" }),
    ).toBe("C:/");

    const remote = "HTTPS://example.test/hero.png?version=2#preview";
    expect(
      resolveMarkdownPreviewImageSource({
        source: `  ${remote}  `,
        markdownPath: "docs/guide.md",
      }),
    ).toBe(remote);
  });

  it("falls back to the undecoded spelling for malformed relative escapes", () => {
    expect(
      resolveMarkdownPreviewImageSource({
        source: "images/bad%ZZ.png",
        markdownPath: "",
        workspaceRoot: "/workspace",
      }),
    ).toBe("images/bad%ZZ.png");
  });
});
