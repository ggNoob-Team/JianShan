import { describe, expect, it } from "vitest";
import { resolveMobilePanelGestureIntent } from "./gesture-intent";

describe("mobile panel gesture intent boundary flows", () => {
  it("rejects a vertical swipe even when it moves toward the panel", () => {
    expect(
      resolveMobilePanelGestureIntent({
        enabled: true,
        openEdge: null,
        deltaX: 18,
        deltaY: 24,
        direction: 1,
        openGesturesBlocked: false,
      }),
    ).toBe("fail");
  });

  it("rejects a horizontal swipe that moves away from the requested panel", () => {
    expect(
      resolveMobilePanelGestureIntent({
        enabled: true,
        openEdge: null,
        deltaX: -11,
        deltaY: 0,
        direction: 1,
        openGesturesBlocked: false,
      }),
    ).toBe("fail");
  });

  it("waits below the activation distance and activates at the horizontal threshold", () => {
    expect(
      resolveMobilePanelGestureIntent({
        enabled: true,
        openEdge: null,
        deltaX: 14,
        deltaY: 0,
        direction: 1,
        openGesturesBlocked: false,
      }),
    ).toBe("wait");
    expect(
      resolveMobilePanelGestureIntent({
        enabled: true,
        openEdge: null,
        deltaX: 15,
        deltaY: 0,
        direction: 1,
        openGesturesBlocked: false,
      }),
    ).toBe("activate");
  });
});
