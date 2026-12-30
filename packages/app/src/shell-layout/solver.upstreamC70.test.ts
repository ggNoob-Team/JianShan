import { describe, expect, it } from "vitest";
import { MIN_EXPLORER_SIDEBAR_WIDTH } from "@/components/explorer-sidebar-layout";
import { solveShellLayout } from "./solver";
import type { ShellIntent, ViewportSnapshot } from "./types";
import { ZERO_SAFE_AREA_INSETS } from "./viewport-model";

function viewport(overrides: Partial<ViewportSnapshot> = {}): ViewportSnapshot {
  return {
    width: 1600,
    height: 900,
    safeArea: ZERO_SAFE_AREA_INSETS,
    topBand: null,
    divisions: [],
    verticalBarEdge: "none",
    verticalBar: null,
    occlusions: [],
    fontScale: 1,
    ...overrides,
  };
}

function intent(overrides: Partial<ShellIntent> = {}): ShellIntent {
  return {
    chromeEnabled: true,
    focusMode: false,
    leadingWantedDocked: true,
    leadingPreferredWidth: 420,
    trailingWantedOpen: true,
    trailingPreferredWidth: 460,
    trailingMinWidth: 360,
    centerMinWidth: 600,
    activeOverlay: "none",
    floatingHeaderEligible: false,
    hasTopLeftWindowControls: false,
    leadingUsageItemShown: false,
    touchPrimaryPointer: false,
    consumesWideTopInset: false,
    ...overrides,
  };
}

describe("official shell layout multi-panel constraints", () => {
  it("keeps two docked sidebars and the center inside the safe-area usable width", () => {
    const result = solveShellLayout(
      viewport({ safeArea: { top: 32, right: 24, bottom: 20, left: 24 } }),
      intent(),
    );

    expect(result.canDockSidebars).toBe(true);
    expect(result.leading.placement).toBe("dock");
    expect(result.trailing.placement).toBe("dock");
    expect(result.leading.width + result.center.width + result.trailing.width).toBe(1552);
    expect(result.center.width).toBeGreaterThanOrEqual(600);
    expect(result.trailing.width).toBeGreaterThanOrEqual(MIN_EXPLORER_SIDEBAR_WIDTH);
    expect(result.leading.visible).toBe(true);
    expect(result.trailing.visible).toBe(true);
  });

  it("switches both panels to overlays below the dock threshold without shrinking the center", () => {
    const result = solveShellLayout(
      viewport({ width: 599, height: 900, safeArea: { top: 44, right: 0, bottom: 34, left: 0 } }),
      intent({ activeOverlay: "trailing", touchPrimaryPointer: true }),
    );

    expect(result.canDockSidebars).toBe(false);
    expect(result.leading.placement).toBe("overlay");
    expect(result.trailing.placement).toBe("overlay");
    expect(result.leading.visible).toBe(true);
    expect(result.trailing.visible).toBe(true);
    expect(result.center.width).toBe(599);
    expect(result.center.chrome.headerVariant).toBe("compact");
    expect(result.center.chrome.showsTabRail).toBe(false);
    expect(result.trailing.interactive).toBe(true);
  });

  it("hides docked chrome in focus mode while preserving top obstruction geometry", () => {
    const result = solveShellLayout(
      viewport({
        width: 1440,
        topBand: { top: 0, trailingObstruction: { width: 120, height: 36 } },
        occlusions: [{ x: 0, y: 0, width: 76, height: 36 }],
      }),
      intent({ focusMode: true, activeOverlay: "leading" }),
    );

    expect(result.leading.placement).toBe("hidden");
    expect(result.trailing.placement).toBe("hidden");
    expect(result.leading.visible).toBe(false);
    expect(result.leading.interactive).toBe(false);
    expect(result.center.width).toBe(1440);
    expect(result.center.chrome.tabRailWidth).toBe(1440 - 76 - 120);
    expect(result.center.chrome.headerVariant).toBe("full");
  });
});
