import { describe, expect, it } from "vitest";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import {
  clampNormalizedSizes,
  closePaneInLayout,
  closeTabInLayout,
  collectAllPanes,
  collectAllTabs,
  convertDraftToAgentInLayout,
  createDefaultLayout,
  createTabInLayout,
  createWorkspaceLayoutWithExplorerSidebar,
  findPaneContainingTab,
  focusPaneInLayout,
  focusTabInLayout,
  getFocusedBrowserId,
  getTreeDepth,
  normalizeLayout,
  moveTabToPaneInLayout,
  openTabInLayoutBackground,
  openTabInLayoutFocused,
  removePaneFromTree,
  removeTabFromTree,
  reorderPaneTabsInLayout,
  resizeSplitInLayout,
  retargetTabInLayout,
  setPaneHiddenInLayout,
  setTabStateInLayout,
  splitPaneEmptyInLayout,
  splitPaneInLayout,
  splitWorkspaceRootRightInLayout,
  type WorkspaceLayout,
} from "./workspace-layout-actions";

function createTab(
  layout: WorkspaceLayout,
  target: WorkspaceTabTarget,
  tabId: string,
  paneId = "main",
) {
  const result = createTabInLayout({
    layout,
    target,
    now: 1,
    placement: { mode: "pane", paneId },
    explorerSidebarPaneId: paneId === "explorer" ? "explorer" : null,
    createTabId: () => tabId,
  });
  if (!result) throw new Error(`Could not create ${tabId}`);
  return result;
}

describe("workspace layout actions deep coverage", () => {
  it("normalizes malformed persisted trees into a usable default layout", () => {
    const layout = normalizeLayout({
      root: {
        kind: "pane",
        pane: {
          id: " main ",
          tabIds: ["duplicate", "duplicate", ""],
          focusedTabId: "missing",
          tabs: [{ tabId: "duplicate", target: { kind: "new_tab" }, createdAt: 4 }],
        },
      },
      focusedPaneId: "missing",
    });
    expect(collectAllPanes(layout.root)).toHaveLength(1);
    expect(collectAllTabs(layout.root)).toHaveLength(1);
    expect(layout.focusedPaneId).toBe("main");
    expect(layout.root).toMatchObject({
      kind: "pane",
      pane: { id: "main", focusedTabId: "duplicate" },
    });
  });

  it("clamps split sizes at the minimum while preserving a normalized total", () => {
    expect(clampNormalizedSizes([])).toEqual([]);
    expect(clampNormalizedSizes([5])).toEqual([1]);
    expect(clampNormalizedSizes([0, -1, Number.NaN])).toEqual([1 / 3, 1 / 3, 1 / 3]);
    const sizes = clampNormalizedSizes([0.001, 0.4995, 0.4995]);
    expect(sizes[0]).toBeGreaterThanOrEqual(0.1);
    expect(sizes.reduce((sum, value) => sum + value, 0)).toBeCloseTo(1);
  });

  it("creates and removes an empty split pane without losing the shell tab", () => {
    const initial = createDefaultLayout();
    const split = splitPaneEmptyInLayout({
      layout: initial,
      targetPaneId: "main",
      position: "right",
      maxTreeDepth: 4,
      createNodeId: (prefix) => `${prefix}-side`,
    });
    expect(split).not.toBeNull();
    if (!split) throw new Error("split expected");
    expect(collectAllPanes(split.layout.root).map((pane) => pane.id)).toEqual([
      "main",
      "pane-side",
    ]);
    expect(getTreeDepth(split.layout.root)).toBe(2);
    const removed = removePaneFromTree(split.layout.root, split.paneId);
    expect(collectAllPanes(removed).map((pane) => pane.id)).toEqual(["main"]);
    const rootSplit = splitWorkspaceRootRightInLayout({
      layout: initial,
      maxTreeDepth: 4,
      createNodeId: (prefix) => `${prefix}-root`,
    });
    expect(rootSplit?.paneId).toBe("pane-root");
  });

  it("rejects split requests for missing tabs and respects the depth limit", () => {
    const initial = createDefaultLayout();
    expect(
      splitPaneInLayout({
        layout: initial,
        targetPaneId: "main",
        tabId: "missing",
        position: "right",
        maxTreeDepth: 4,
        createNodeId: (prefix) => `${prefix}-x`,
      }),
    ).toBeNull();
    const tabbed = createTab(initial, { kind: "agent", agentId: "agent-1" }, "agent-tab");
    expect(
      splitPaneInLayout({
        layout: tabbed.layout,
        targetPaneId: "main",
        tabId: "agent-tab",
        position: "right",
        maxTreeDepth: 1,
        createNodeId: (prefix) => `${prefix}-x`,
      }),
    ).toBeNull();
  });

  it("opens a background tab without stealing focus, then focuses and retargets it", () => {
    const first = createTab(
      createDefaultLayout(),
      { kind: "agent", agentId: "agent-1" },
      "agent-tab",
    );
    const second = openTabInLayoutBackground({
      layout: first.layout,
      target: { kind: "terminal", terminalId: "terminal-1" },
      now: 2,
      placement: { mode: "pane", paneId: "main" },
      explorerSidebarPaneId: null,
    });
    expect(second?.layout.focusedPaneId).toBe("main");
    expect(second?.layout.root).toMatchObject({
      kind: "pane",
      pane: { focusedTabId: "agent-tab" },
    });
    if (!second) throw new Error("background tab expected");
    const focused = focusTabInLayout({ layout: second.layout, tabId: "terminal_terminal-1" });
    expect(focused?.root).toMatchObject({
      kind: "pane",
      pane: { focusedTabId: "terminal_terminal-1" },
    });
    const retargeted = retargetTabInLayout({
      layout: focused ?? second.layout,
      tabId: "terminal_terminal-1",
      target: { kind: "browser", browserId: "browser-1" },
      explorerSidebarPaneId: null,
    });
    expect(retargeted?.tabId).toBe("browser_browser-1");
    expect(
      collectAllTabs(retargeted?.layout.root ?? second.layout.root).find(
        (tab) => tab.tabId === "browser_browser-1",
      ),
    ).toMatchObject({
      tabId: "browser_browser-1",
      target: { kind: "browser", browserId: "browser-1" },
    });
  });

  it("replaces a sole new-tab shell and stores tab state", () => {
    const created = createTabInLayout({
      layout: createDefaultLayout(),
      target: { kind: "new_tab" },
      now: 1,
      placement: { mode: "pane", paneId: "main" },
      explorerSidebarPaneId: null,
      createTabId: () => "new-tab",
    });
    expect(created).not.toBeNull();
    if (!created) throw new Error("new tab expected");
    const opened = openTabInLayoutFocused({
      layout: created.layout,
      target: { kind: "draft", draftId: "draft-1" },
      now: 2,
      placement: { mode: "pane", paneId: "main" },
      explorerSidebarPaneId: null,
    });
    expect(opened?.tabId).toBe("draft-1");
    if (!opened) throw new Error("draft expected");
    const withState = setTabStateInLayout({
      layout: opened.layout,
      tabId: opened.tabId,
      state: { step: 2 },
    });
    expect(
      collectAllTabs((withState ?? opened.layout).root).find((tab) => tab.tabId === opened.tabId)
        ?.state,
    ).toEqual({ step: 2 });
  });

  it("moves, reorders, hides, and closes tabs while retaining a visible pane", () => {
    const split = splitPaneEmptyInLayout({
      layout: createDefaultLayout(),
      targetPaneId: "main",
      position: "right",
      maxTreeDepth: 4,
      createNodeId: (prefix) => `${prefix}-side`,
    });
    expect(split).not.toBeNull();
    if (!split) throw new Error("split expected");
    const tabbed = createTab(
      split.layout,
      { kind: "agent", agentId: "agent-1" },
      "agent-tab",
      "main",
    );
    const supporting = createTab(
      tabbed.layout,
      { kind: "terminal", terminalId: "terminal-1" },
      "terminal-tab",
      "main",
    );
    const movedLayout = moveTabToPaneInLayout({
      layout: supporting.layout,
      tabId: "agent-tab",
      toPaneId: split.paneId,
      explorerSidebarPaneId: null,
    });
    expect(movedLayout?.focusedPaneId).toBe(split.paneId);
    expect(findPaneContainingTab(movedLayout?.root ?? tabbed.layout.root, "agent-tab")?.id).toBe(
      split.paneId,
    );
    const reordered = reorderPaneTabsInLayout({
      layout: movedLayout ?? tabbed.layout,
      paneId: split.paneId,
      tabIds: ["agent-tab"],
    });
    expect(reordered).not.toBeNull();
    const hidden = setPaneHiddenInLayout({
      layout: reordered ?? supporting.layout,
      paneId: split.paneId,
      hidden: true,
    });
    expect(hidden?.focusedPaneId).toBe("main");
    const closed = closeTabInLayout({
      layout: hidden ?? supporting.layout,
      tabId: "agent-tab",
      explorerSidebarPaneId: null,
    });
    expect(closed).not.toBeNull();
  });

  it("focuses browser tabs and converts drafts to canonical agents", () => {
    const draft = createTab(
      createDefaultLayout(),
      { kind: "draft", draftId: "draft-1" },
      "draft-tab",
    );
    const converted = convertDraftToAgentInLayout({
      layout: draft.layout,
      tabId: "draft-tab",
      agentId: "agent-1",
      explorerSidebarPaneId: null,
    });
    expect(converted?.tabId).toBe("agent_agent-1");
    const browser = createTab(
      converted?.layout ?? draft.layout,
      { kind: "browser", browserId: "browser-1" },
      "browser-tab",
    );
    const nonBrowser = focusTabInLayout({ layout: browser.layout, tabId: "agent_agent-1" });
    expect(getFocusedBrowserId(nonBrowser ?? browser.layout)).toBeNull();
    const focused = focusTabInLayout({
      layout: nonBrowser ?? browser.layout,
      tabId: "browser-tab",
    });
    expect(getFocusedBrowserId(focused ?? nonBrowser ?? browser.layout)).toBe("browser-1");
  });

  it("updates split sizes and handles explorer pane dismissal", () => {
    const explorer = createWorkspaceLayoutWithExplorerSidebar();
    const split = resizeSplitInLayout({
      layout: explorer,
      groupId: "workspace-root",
      sizes: [0.2, 0.8],
    });
    expect(split.root).toMatchObject({ kind: "group", group: { sizes: [0.2, 0.8] } });
    expect(
      closePaneInLayout({
        layout: explorer,
        paneId: "explorer",
        explorerSidebarPaneId: "explorer",
      }),
    ).not.toBeNull();
    expect(
      closePaneInLayout({ layout: explorer, paneId: "main", explorerSidebarPaneId: "explorer" }),
    ).toBeNull();
  });

  it("removes a tab from a tree while preserving an empty main pane", () => {
    const tabbed = createTab(
      createDefaultLayout(),
      { kind: "agent", agentId: "agent-1" },
      "agent-tab",
    );
    const root = removeTabFromTree(tabbed.layout.root, "agent-tab");
    expect(collectAllPanes(root)).toHaveLength(1);
    expect(collectAllTabs(root)[0]?.target).toEqual({ kind: "new_tab" });
  });

  it("returns null when focus or close targets do not exist", () => {
    const layout = createDefaultLayout();
    expect(focusPaneInLayout({ layout, paneId: "missing" })).toBeNull();
    expect(focusTabInLayout({ layout, tabId: "missing" })).toBeNull();
    expect(closeTabInLayout({ layout, tabId: "missing", explorerSidebarPaneId: null })).toBeNull();
    expect(
      openTabInLayoutFocused({
        layout,
        target: { kind: "agent", agentId: "agent-2" },
        now: 1,
        placement: { mode: "pane", paneId: "missing" },
        explorerSidebarPaneId: "explorer",
      }),
    ).not.toBeNull();
  });
});
