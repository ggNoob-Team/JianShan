import { describe, expect, it } from "vitest";
import {
  hasMultipleVisiblePanes,
  resolveSplitContainerRoot,
  splitNodeContainsPane,
} from "./split-container-focus";
import type { SplitNode } from "@/stores/workspace-layout-store";

function pane(id: string, hidden = false): SplitNode {
  return {
    kind: "pane",
    pane: { id, tabIds: [], focusedTabId: null, ...(hidden ? { hidden: true } : {}) },
  };
}

function groupedRoot(): SplitNode {
  return {
    kind: "group",
    group: {
      id: "root",
      direction: "horizontal",
      children: [pane("main"), pane("side")],
      sizes: [0.6, 0.4],
    },
  };
}

describe("split-container focus behavior lane AD70h", () => {
  it("projects an existing focused pane only while focus mode is enabled", () => {
    const root = groupedRoot();

    expect(
      resolveSplitContainerRoot({ root, focusedPaneId: "main", focusModeEnabled: false }),
    ).toEqual({
      root,
      usesFallbackStrip: false,
    });
    expect(
      resolveSplitContainerRoot({ root, focusedPaneId: "main", focusModeEnabled: true }),
    ).toEqual({
      root: pane("main"),
      usesFallbackStrip: false,
    });
    expect(splitNodeContainsPane(root, "side")).toBe(true);
    expect(splitNodeContainsPane(root, "missing")).toBe(false);
  });

  it("falls back to the full tree when focus mode points at a hidden or missing pane", () => {
    const root: SplitNode = {
      kind: "group",
      group: {
        id: "root",
        direction: "horizontal",
        children: [pane("main"), pane("side", true)],
        sizes: [0.6, 0.4],
      },
    };

    expect(
      resolveSplitContainerRoot({ root, focusedPaneId: "side", focusModeEnabled: true }),
    ).toEqual({
      root,
      usesFallbackStrip: true,
    });
    expect(
      resolveSplitContainerRoot({ root, focusedPaneId: "missing", focusModeEnabled: true }),
    ).toEqual({
      root,
      usesFallbackStrip: true,
    });
    expect(hasMultipleVisiblePanes(root)).toBe(false);
    expect(hasMultipleVisiblePanes(groupedRoot())).toBe(true);
  });
});
