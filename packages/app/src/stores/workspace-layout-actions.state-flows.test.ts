import { describe, expect, it } from "vitest";

import type { WorkspaceTab } from "@/workspace-tabs/model";
import {
  closeTabInLayout,
  collectAllPanes,
  collectAllTabs,
  createDefaultLayout,
  createTabInLayout,
  createWorkspaceLayoutWithExplorerSidebar,
  findPaneById,
  findPaneContainingTab,
  focusPaneInLayout,
  moveTabToPaneInLayout,
  openTabInLayoutBackground,
  openTabInLayoutFocused,
  reconcileWorkspaceTabs,
  reorderPaneTabsInLayout,
  setPaneHiddenInLayout,
  splitPaneEmptyInLayout,
  type WorkspaceLayout,
} from "./workspace-layout-actions";

function createTab(
  layout: WorkspaceLayout,
  target: WorkspaceTab["target"],
  tabId: string,
  now = 1,
  paneId = "main",
): { layout: WorkspaceLayout; tabId: string } {
  const result = createTabInLayout({
    layout,
    target,
    now,
    placement: { mode: "pane", paneId },
    explorerSidebarPaneId: paneId === "explorer" ? "explorer" : null,
    createTabId: () => tabId,
  });
  if (!result) throw new Error(`Could not create ${tabId}`);
  return result;
}

function splitWithEmptyPane(layout: WorkspaceLayout): { layout: WorkspaceLayout; paneId: string } {
  const result = splitPaneEmptyInLayout({
    layout,
    targetPaneId: "main",
    position: "right",
    maxTreeDepth: 5,
    createNodeId: (prefix) => (prefix === "pane" ? "side" : "root-group"),
  });
  if (!result) throw new Error("Could not create the side pane");
  return result;
}

describe("workspace-layout-actions state flows", () => {
  it("keeps a background reveal in place, then honors an explicit pane move", () => {
    const first = createTab(
      createDefaultLayout(),
      { kind: "agent", agentId: "agent-1" },
      "agent-tab",
    );
    const split = splitWithEmptyPane(first.layout);
    const background = openTabInLayoutBackground({
      layout: split.layout,
      target: { kind: "agent", agentId: "agent-1" },
      now: 2,
      placement: { mode: "prefer", paneId: split.paneId },
      explorerSidebarPaneId: null,
    });

    if (!background) throw new Error("Expected the existing tab to be found");
    expect(background.tabId).toBe("agent-tab");
    expect(background.layout.focusedPaneId).toBe(split.paneId);
    expect(findPaneContainingTab(background.layout.root, "agent-tab")?.id).toBe("main");

    const focused = openTabInLayoutFocused({
      layout: background.layout,
      target: { kind: "agent", agentId: "agent-1" },
      now: 3,
      placement: { mode: "pane", paneId: split.paneId },
      explorerSidebarPaneId: null,
    });

    if (!focused) throw new Error("Expected the existing tab to be revealed");
    expect(focused.tabId).toBe("agent-tab");
    expect(focused.layout.focusedPaneId).toBe(split.paneId);
    expect(findPaneContainingTab(focused.layout.root, "agent-tab")?.id).toBe(split.paneId);
  });

  it("hides a focused pane by transferring focus, but refuses to hide the last visible pane", () => {
    const split = splitWithEmptyPane(createDefaultLayout());
    const hiddenMain = setPaneHiddenInLayout({
      layout: split.layout,
      paneId: "main",
      hidden: true,
    });

    if (!hiddenMain) throw new Error("Expected the main pane to hide");
    expect(hiddenMain.focusedPaneId).toBe(split.paneId);
    expect(findPaneById(hiddenMain.root, "main")?.hidden).toBe(true);
    expect(
      setPaneHiddenInLayout({ layout: hiddenMain, paneId: split.paneId, hidden: true }),
    ).toBeNull();

    const shownMain = setPaneHiddenInLayout({ layout: hiddenMain, paneId: "main", hidden: false });
    if (!shownMain) throw new Error("Expected the main pane to show");
    expect(findPaneById(shownMain.root, "main")?.hidden).toBeUndefined();
    expect(shownMain.focusedPaneId).toBe(split.paneId);
  });

  it("rejects a move into a hidden pane, then allows it after the pane is shown", () => {
    const layout = createWorkspaceLayoutWithExplorerSidebar();
    const agent = createTab(layout, { kind: "agent", agentId: "agent-1" }, "agent-tab");

    const rejected = moveTabToPaneInLayout({
      layout: agent.layout,
      tabId: agent.tabId,
      toPaneId: "explorer",
      explorerSidebarPaneId: "explorer",
    });

    if (!rejected) throw new Error("Expected the Explorer move to produce a layout");
    expect(findPaneContainingTab(rejected.root, agent.tabId)?.id).toBe("explorer");

    const shown = setPaneHiddenInLayout({
      layout: agent.layout,
      paneId: "explorer",
      hidden: false,
    });
    if (!shown) throw new Error("Expected the hidden Explorer pane to show");
    const moved = moveTabToPaneInLayout({
      layout: shown,
      tabId: agent.tabId,
      toPaneId: "explorer",
      explorerSidebarPaneId: "explorer",
    });

    if (!moved) throw new Error("Expected the visible Explorer pane to accept the agent");
    expect(moved.focusedPaneId).toBe("explorer");
    expect(findPaneContainingTab(moved.root, agent.tabId)?.id).toBe("explorer");
  });

  it("prunes a hidden agent after it was active, while a pending draft prevents entity churn", () => {
    const first = reconcileWorkspaceTabs(
      { layout: createDefaultLayout(), explorerSidebarPaneId: null },
      {
        agentsHydrated: true,
        terminalsHydrated: true,
        activeAgentIds: ["agent-1"],
        autoOpenAgentIds: ["agent-1"],
        standaloneTerminalIds: [],
      },
    );
    expect(collectAllTabs(first.layout.root).map((tab) => tab.target)).toContainEqual({
      kind: "agent",
      agentId: "agent-1",
    });

    const second = reconcileWorkspaceTabs(
      {
        ...first,
        hiddenAgentIds: new Set(["agent-1"]),
      },
      {
        agentsHydrated: true,
        terminalsHydrated: true,
        activeAgentIds: [],
        autoOpenAgentIds: [],
        standaloneTerminalIds: [],
        hasActivePendingDraftCreate: true,
      },
    );

    expect(collectAllTabs(second.layout.root).map((tab) => tab.target.kind)).toEqual(["new_tab"]);
    expect(second.pinnedAgentIds).toEqual(new Set());
  });

  it("reorders only known tabs and reports failure for an unknown pane", () => {
    const first = createTab(
      createDefaultLayout(),
      { kind: "agent", agentId: "agent-1" },
      "agent-1",
    );
    const second = createTab(
      first.layout,
      { kind: "terminal", terminalId: "terminal-1" },
      "terminal-1",
      2,
    );

    const reordered = reorderPaneTabsInLayout({
      layout: second.layout,
      paneId: "main",
      tabIds: ["terminal-1", "missing", "agent-1"],
    });
    if (!reordered) throw new Error("Expected the main pane to reorder");
    expect(findPaneById(reordered.root, "main")?.tabIds).toEqual(["terminal-1", "agent-1"]);
    expect(
      reorderPaneTabsInLayout({ layout: second.layout, paneId: "missing", tabIds: [] }),
    ).toBeNull();
  });

  it("keeps parent edges valid when closing a parent and selects its child", () => {
    const parent = createTab(createDefaultLayout(), { kind: "agent", agentId: "parent" }, "parent");
    const child = createTab(
      parent.layout,
      { kind: "provider_subagent", parentAgentId: "parent", subagentId: "child" },
      "child",
    );
    const layout: WorkspaceLayout = {
      ...child.layout,
      parentTabIdByTabId: { child: "parent" },
    };

    const closed = closeTabInLayout({
      layout,
      tabId: "parent",
      explorerSidebarPaneId: null,
    });
    if (!closed) throw new Error("Expected the parent to close");
    expect(collectAllTabs(closed.root).map((tab) => tab.tabId)).toEqual(["child"]);
    expect(closed.focusedPaneId).toBe("main");
    expect(findPaneById(closed.root, "main")?.focusedTabId).toBe("child");
    expect(closed.parentTabIdByTabId).toBeUndefined();
  });

  it("reveals a hidden pane through focusPaneInLayout and rejects an already-focused pane", () => {
    const split = splitWithEmptyPane(createDefaultLayout());
    const hidden = setPaneHiddenInLayout({
      layout: split.layout,
      paneId: split.paneId,
      hidden: true,
    });
    if (!hidden) throw new Error("Expected the side pane to hide");

    const focused = focusPaneInLayout({ layout: hidden, paneId: split.paneId });
    if (!focused) throw new Error("Expected hidden focus to reveal the pane");
    expect(focused.focusedPaneId).toBe(split.paneId);
    expect(findPaneById(focused.root, split.paneId)?.hidden).toBeUndefined();
    expect(focusPaneInLayout({ layout: focused, paneId: split.paneId })).toBeNull();
    expect(collectAllPanes(focused.root).map((pane) => pane.id)).toEqual(["main", split.paneId]);
  });
});
