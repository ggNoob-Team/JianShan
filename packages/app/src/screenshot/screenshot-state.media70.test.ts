import { describe, expect, it } from "vitest";
import { clampCropRect, cropDisplayRectToSource } from "./model";
import { consumePendingScreenshot, setPendingScreenshot } from "./pending-capture";
import type { AttachmentMetadata } from "@/attachments/types";

const screenshot: AttachmentMetadata = {
  id: "att_screenshot_media70",
  mimeType: "image/png",
  storageType: "web-indexeddb",
  storageKey: "att_screenshot_media70",
  byteSize: 10,
  createdAt: 1766880000000,
};

describe("screenshot state media behavior", () => {
  it("clamps an oversized crop to the canvas while preserving the minimum selection", () => {
    expect(
      clampCropRect({ x: -10, y: 90, width: 500, height: 500 }, { width: 100, height: 100 }, 12),
    ).toEqual({ x: 0, y: 88, width: 100, height: 12 });
    expect(
      clampCropRect({ x: 20, y: 20, width: 0, height: 0 }, { width: 100, height: 100 }, 12),
    ).toEqual({ x: 20, y: 20, width: 12, height: 12 });
  });

  it("maps display crop coordinates to rounded source pixels and rejects invalid canvases", () => {
    expect(
      cropDisplayRectToSource(
        { x: 10, y: 5, width: 20, height: 15 },
        { width: 100, height: 50 },
        { width: 400, height: 200 },
      ),
    ).toEqual({ originX: 40, originY: 20, width: 80, height: 60 });
    expect(() =>
      cropDisplayRectToSource(
        { x: 0, y: 0, width: 1, height: 1 },
        { width: 0, height: 10 },
        { width: 1, height: 1 },
      ),
    ).toThrow("Canvas size must be positive");
  });

  it("stores one pending screenshot and consumes it exactly once", () => {
    expect(consumePendingScreenshot()).toBeNull();
    setPendingScreenshot(screenshot);
    expect(consumePendingScreenshot()).toEqual(screenshot);
    expect(consumePendingScreenshot()).toBeNull();
  });
});
