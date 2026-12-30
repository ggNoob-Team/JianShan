import { describe, expect, it } from "vitest";
import {
  areNativeGeometryEventsEqual,
  areViewportSnapshotsEqual,
  buildChromeObstructionOcclusions,
  buildViewportSnapshotFromNative,
  buildViewportSnapshotFromWeb,
  ZERO_SAFE_AREA_INSETS,
} from "./viewport-model";
import type { NativeWindowGeometryEvent } from "./types";

const fallbackWindow = { width: 1280, height: 800, scale: 1, fontScale: 1 };
const fallbackInsets = { top: 24, right: 0, bottom: 20, left: 0 };

function nativeEvent(
  overrides: Partial<NativeWindowGeometryEvent> = {},
): NativeWindowGeometryEvent {
  return {
    bounds: { x: 0, y: 0, width: 1280, height: 800 },
    divisions: [],
    verticalBarEdge: "none",
    verticalBar: null,
    occlusions: [],
    safeAreaInsets: { top: 24, right: 0, bottom: 20, left: 0 },
    ...overrides,
  };
}

describe("official viewport model geometry recovery", () => {
  it("reconstructs native safe area, divisions, bars, and occlusions as one snapshot", () => {
    const result = buildViewportSnapshotFromNative({
      nativeEvent: nativeEvent({
        bounds: { x: 0, y: 0, width: 1024, height: 768 },
        divisions: [{ x: 480, y: 0, width: 16, height: 768 }],
        verticalBarEdge: "trailing",
        verticalBar: { x: 1008, y: 0, width: 16, height: 768 },
        occlusions: [{ x: 0, y: 0, width: 72, height: 36 }],
        safeAreaInsets: { top: 44, right: 12, bottom: 18, left: 8 },
        fontScale: 1.25,
      }),
      fallbackWindow,
      fallbackInsets,
    });

    expect(result.snapshot).toMatchObject({
      width: 1024,
      height: 768,
      safeArea: { top: 44, right: 12, bottom: 18, left: 8 },
      divisions: [{ x: 480, y: 0, width: 16, height: 768 }],
      verticalBarEdge: "trailing",
      verticalBar: { x: 1008, y: 0, width: 16, height: 768 },
      occlusions: [{ x: 0, y: 0, width: 72, height: 36 }],
      fontScale: 1.25,
    });
    expect(result.windowLayout).toBe(result.snapshot.windowLayout);
  });

  it("builds symmetric web chrome obstructions and removes them when the chrome closes", () => {
    expect(
      buildChromeObstructionOcclusions(1200, {
        topLeft: { width: 84, height: 40 },
        topRight: { width: 132, height: 40 },
      }),
    ).toEqual([
      { x: 0, y: 0, width: 84, height: 40 },
      { x: 1068, y: 0, width: 132, height: 40 },
    ]);

    const withChrome = buildViewportSnapshotFromWeb({
      width: 1200,
      height: 800,
      fontScale: 1,
      safeArea: { top: 32, right: 0, bottom: 16, left: 0 },
      chromeObstruction: { topLeft: { width: 84, height: 40 }, topRight: null },
    });
    const withoutChrome = buildViewportSnapshotFromWeb({
      width: 1200,
      height: 800,
      fontScale: 1,
      safeArea: { top: 32, right: 0, bottom: 16, left: 0 },
      chromeObstruction: null,
    });

    expect(withChrome.occlusions).toEqual([{ x: 0, y: 0, width: 84, height: 40 }]);
    expect(withoutChrome.occlusions).toEqual([]);
    expect(areViewportSnapshotsEqual(withChrome, withoutChrome)).toBe(false);
  });

  it("deduplicates restored native geometry but detects a changed panel division", () => {
    const first = nativeEvent({ divisions: [{ x: 480, y: 0, width: 16, height: 768 }] });
    const restored = nativeEvent({ divisions: [{ x: 480, y: 0, width: 16, height: 768 }] });
    const changed = nativeEvent({ divisions: [{ x: 520, y: 0, width: 16, height: 768 }] });

    expect(areNativeGeometryEventsEqual(first, restored)).toBe(true);
    expect(areNativeGeometryEventsEqual(first, changed)).toBe(false);

    const firstSnapshot = buildViewportSnapshotFromNative({
      nativeEvent: first,
      fallbackWindow,
      fallbackInsets,
    }).snapshot;
    const restoredSnapshot = buildViewportSnapshotFromNative({
      nativeEvent: restored,
      fallbackWindow,
      fallbackInsets,
    }).snapshot;
    expect(areViewportSnapshotsEqual(firstSnapshot, restoredSnapshot)).toBe(true);
    expect(ZERO_SAFE_AREA_INSETS).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  });
});
