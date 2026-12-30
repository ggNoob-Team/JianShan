import { describe, expect, it } from "vitest";
import {
  createBrowserCaptureService,
  type BrowserCaptureImage,
  type BrowserCaptureRect,
} from "./browser-capture.js";

class LaneImage implements BrowserCaptureImage {
  public constructor(
    private readonly empty: boolean,
    private readonly dataUrl: string,
  ) {}
  public isEmpty(): boolean {
    return this.empty;
  }
  public toDataURL(): string {
    return this.dataUrl;
  }
}

describe("browser capture lane I-h behavior", () => {
  it("scales CSS bounds by zoom and returns the captured data URL", async () => {
    const rects: BrowserCaptureRect[] = [];
    const service = createBrowserCaptureService({
      findGuest: () => ({
        isDestroyed: () => false,
        getZoomFactor: () => 1.5,
        capturePage: async (rect) => {
          rects.push(rect);
          return new LaneImage(false, "data:image/png;base64,captured");
        },
      }),
      decodeImage: (dataUrl) => new LaneImage(false, dataUrl),
      clipboard: { write: async () => {} },
      warn: () => {},
    });

    const result = await service.capture({
      browserId: "browser-a",
      hostWebContentsId: 10,
      rect: { x: -2.4, y: 3.2, width: 20.1, height: 10.2 },
    });

    expect(result).toBe("data:image/png;base64,captured");
    expect(rects).toEqual([{ x: 0, y: 5, width: 30, height: 15 }]);
  });

  it("rejects invalid or unavailable capture targets and records capture failures", async () => {
    const warnings: Array<{ event: string; details: Record<string, unknown> }> = [];
    const service = createBrowserCaptureService({
      findGuest: (browserId) =>
        browserId === "destroyed"
          ? {
              isDestroyed: () => true,
              getZoomFactor: () => 1,
              capturePage: async () => new LaneImage(false, "data:image/png;base64,nope"),
            }
          : {
              isDestroyed: () => false,
              getZoomFactor: () => 1,
              capturePage: async () => {
                throw new Error("surface gone");
              },
            },
      decodeImage: (dataUrl) => new LaneImage(false, dataUrl),
      clipboard: { write: async () => {} },
      warn: (event, details) => warnings.push({ event, details }),
    });

    expect(await service.capture({ browserId: "", hostWebContentsId: 10, rect: {} })).toBeNull();
    expect(
      await service.capture({ browserId: "destroyed", hostWebContentsId: 10, rect: {} }),
    ).toBeNull();
    expect(
      await service.capture({
        browserId: "browser-a",
        hostWebContentsId: 10,
        rect: { x: 0, y: 0, width: 10, height: 10 },
      }),
    ).toBeNull();
    expect(warnings).toEqual([
      {
        event: "capture-failed",
        details: { browserId: "browser-a", error: new Error("surface gone") },
      },
    ]);
  });

  it("copies valid text and images, while reporting decode failures and empty payloads", async () => {
    const writes: Array<{ text: string | null; image: BrowserCaptureImage | null }> = [];
    const warnings: Array<{ event: string; details: Record<string, unknown> }> = [];
    const service = createBrowserCaptureService({
      findGuest: () => null,
      decodeImage: (dataUrl) => {
        if (dataUrl.includes("bad")) throw new Error("invalid image");
        return new LaneImage(false, dataUrl);
      },
      clipboard: {
        write: async (input) => {
          writes.push(input);
        },
      },
      warn: (event, details) => warnings.push({ event, details }),
    });

    await expect(
      service.copy({ text: "hello", imageDataUrl: "data:image/png;base64,ok" }),
    ).resolves.toBe(true);
    await expect(service.copy({ imageDataUrl: "data:image/png;base64,bad" })).resolves.toBe(false);
    await expect(service.copy({ imageDataUrl: "https://example.test/not-image" })).resolves.toBe(
      false,
    );

    expect(writes).toHaveLength(1);
    expect(writes[0]?.text).toBe("hello");
    expect(writes[0]?.image).toEqual(new LaneImage(false, "data:image/png;base64,ok"));
    expect(warnings).toEqual([
      { event: "image-decode-failed", details: { error: new Error("invalid image") } },
    ]);
  });
});
