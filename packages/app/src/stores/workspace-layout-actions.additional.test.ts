import { describe, expect, it } from "vitest";
import {
  collectAllPanes,
  collectAllTabs,
  createDefaultLayout,
  createWorkspaceLayoutWithExplorerSidebar,
  findPaneById,
  normalizeLayout,
  openTabInLayoutFocused,
} from "./workspace-layout-actions";

describe("workspace layout actions", () => {
  it("creates the ordinary layout with a focused new-tab pane", () => {
    const layout = createDefaultLayout();
    const panes = collectAllPanes(layout.root);

    expect(layout.focusedPaneId).toBe("main");
    expect(panes).toHaveLength(1);
    expect(panes[0]?.id).toBe("main");
    expect(collectAllTabs(layout.root)[0]?.target).toEqual({ kind: "new_tab" });
  });

  it("creates a hidden explorer pane with stable utility tabs", () => {
    const layout = createWorkspaceLayoutWithExplorerSidebar();
    const explorer = findPaneById(layout.root, "explorer");

    expect(explorer?.hidden).toBe(true);
    expect(explorer?.tabIds).toEqual(["files", "changes_tree"]);
    expect(
      collectAllTabs(layout.root)
        .filter((tab) => explorer?.tabIds.includes(tab.tabId))
        .map((tab) => tab.target),
    ).toEqual([{ kind: "files" }, { kind: "changes_tree" }]);
  });

  it("normalizes invalid focus and duplicate tab ids without losing valid tabs", () => {
    const normalized = normalizeLayout({
      root: {
        kind: "pane",
        pane: {
          id: " main ",
          tabIds: ["tab-1", "tab-1", ""],
          focusedTabId: "missing",
          tabs: [{ tabId: "tab-1", target: { kind: "agent", agentId: "agent-1" }, createdAt: 1 }],
        },
      },
      focusedPaneId: "missing",
    });

    expect(normalized.focusedPaneId).toBe("main");
    expect(collectAllTabs(normalized.root).map((tab) => tab.tabId)).toEqual(["tab-1"]);
    expect(findPaneById(normalized.root, "main")?.focusedTabId).toBe("tab-1");
  });

  it("reuses an existing equivalent tab without duplicating the target", () => {
    const layout = createWorkspaceLayoutWithExplorerSidebar();
    const result = openTabInLayoutFocused({
      layout,
      target: { kind: "files" },
      now: 10,
      placement: { mode: "focused" },
      explorerSidebarPaneId: "explorer",
    });
    if (!result) throw new Error("Expected the files panel to be available in the explorer pane");

    const reopened = openTabInLayoutFocused({
      layout: result.layout,
      target: { kind: "files" },
      now: 11,
      placement: { mode: "focused" },
      explorerSidebarPaneId: "explorer",
    });
    if (!reopened) throw new Error("Expected the existing files panel to be revealed");

    const filesTabs = collectAllTabs(reopened.layout.root).filter(
      (tab) => tab.target.kind === "files",
    );
    expect(filesTabs).toHaveLength(1);
    expect(reopened.layout.focusedPaneId).toBe("explorer");
  });
});
