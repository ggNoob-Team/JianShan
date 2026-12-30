import { describe, expect, it } from "vitest";
import type { WorkspaceTab } from "@/workspace-tabs/model";
import {
  closePaneInLayout,
  closeTabInLayout,
  collectAllPanes,
  collectAllTabs,
  createDefaultLayout,
  createTabInLayout,
  createWorkspaceLayoutWithExplorerSidebar,
  findPaneById,
  findPaneContainingTab,
  moveTabToPaneInLayout,
  reorderPaneTabsInLayout,
  restoreWorkspaceLayout,
  resizeSplitInLayout,
  stripEphemeralTabsFromLayout,
  reconcileWorkspaceTabs,
  setPaneHiddenInLayout,
  splitPaneEmptyInLayout,
  splitPaneInLayout,
  type WorkspaceLayout,
} from "./workspace-layout-actions";

function createTab(
  layout: WorkspaceLayout,
  target: WorkspaceTab["target"],
  tabId: string,
  paneId = "main",
): WorkspaceLayout {
  const result = createTabInLayout({
    layout,
    target,
    now: 1,
    placement: { mode: "pane", paneId },
    explorerSidebarPaneId: paneId === "explorer" ? "explorer" : null,
    createTabId: () => tabId,
  });
  if (!result) throw new Error(`Could not create ${tabId}`);
  return result.layout;
}

function createNodeIdFactory() {
  let index = 0;
  return (prefix: string) => `${prefix}-lane-${++index}`;
}

function splitEmpty(layout: WorkspaceLayout, targetPaneId = "main") {
  const result = splitPaneEmptyInLayout({
    layout,
    targetPaneId,
    position: "right",
    maxTreeDepth: 5,
    createNodeId: createNodeIdFactory(),
  });
  if (!result) throw new Error(`Could not split ${targetPaneId}`);
  return result;
}

describe("workspace layout actions lane AD70g", () => {
  it("splits a tab into a pane, moves another tab, resizes the group, and closes the side pane", () => {
    const agentLayout = createTab(
      createDefaultLayout(),
      { kind: "agent", agentId: "agent-1" },
      "agent-tab",
    );
    const terminalLayout = createTab(
      agentLayout,
      { kind: "terminal", terminalId: "terminal-1" },
      "terminal-tab",
    );
    const split = splitPaneInLayout({
      layout: terminalLayout,
      targetPaneId: "main",
      tabId: "agent-tab",
      position: "right",
      maxTreeDepth: 5,
      createNodeId: createNodeIdFactory(),
    });
    if (!split) throw new Error("Expected the agent tab to split");

    expect(split.paneId).not.toBe("main");
    expect(findPaneContainingTab(split.layout.root, "agent-tab")?.id).toBe(split.paneId);
    expect(findPaneById(split.layout.root, "main")?.tabIds).toEqual(["terminal-tab"]);

    const groupId = split.layout.root.kind === "group" ? split.layout.root.group.id : null;
    if (!groupId) throw new Error("Expected the split root to be a group");
    const resized = resizeSplitInLayout({
      layout: split.layout,
      groupId,
      sizes: [0.7, 0.3],
    });
    expect(resized.root).toMatchObject({
      kind: "group",
      group: { id: groupId, sizes: [0.7, 0.3] },
    });

    const moved = moveTabToPaneInLayout({
      layout: resized,
      tabId: "terminal-tab",
      toPaneId: split.paneId,
      explorerSidebarPaneId: null,
    });
    if (!moved) throw new Error("Expected the terminal tab to move");
    expect(moved.root.kind).toBe("pane");
    expect(findPaneById(moved.root, split.paneId)?.tabIds).toEqual(["agent-tab", "terminal-tab"]);
    expect(moved.focusedPaneId).toBe(split.paneId);

    const reordered = reorderPaneTabsInLayout({
      layout: moved,
      paneId: split.paneId,
      tabIds: ["terminal-tab", "agent-tab"],
    });
    if (!reordered) throw new Error("Expected the pane tabs to reorder");
    expect(findPaneById(reordered.root, split.paneId)?.tabIds).toEqual([
      "terminal-tab",
      "agent-tab",
    ]);

    expect(
      closePaneInLayout({
        layout: reordered,
        paneId: split.paneId,
        explorerSidebarPaneId: null,
      }),
    ).toBeNull();
  });

  it("closes the active tab onto its successor and strips ephemeral placeholders before persistence", () => {
    const layout = createTab(
      createTab(createDefaultLayout(), { kind: "agent", agentId: "agent-1" }, "agent-tab"),
      { kind: "terminal", terminalId: "terminal-1" },
      "terminal-tab",
    );
    const closed = closeTabInLayout({
      layout,
      tabId: "agent-tab",
      explorerSidebarPaneId: null,
    });
    if (!closed) throw new Error("Expected the active tab to close");
    expect(findPaneById(closed.root, "main")?.tabIds).toEqual(["terminal-tab"]);
    expect(findPaneById(closed.root, "main")?.focusedTabId).toBe("terminal-tab");

    const stripped = stripEphemeralTabsFromLayout(createDefaultLayout());
    expect(collectAllTabs(stripped.root)).toEqual([]);
    expect(stripped.focusedPaneId).toBe("main");
  });

  it("keeps the workspace visible while restoring a hidden ordinary pane and rejects the last-pane close", () => {
    const split = splitEmpty(createDefaultLayout());
    const hiddenMain = setPaneHiddenInLayout({
      layout: split.layout,
      paneId: "main",
      hidden: true,
    });
    if (!hiddenMain) throw new Error("Expected the main pane to hide");

    if (hiddenMain.root.kind !== "group") throw new Error("Expected a split group");
    const hiddenSide: WorkspaceLayout = {
      ...hiddenMain,
      root: {
        kind: "group",
        group: {
          ...hiddenMain.root.group,
          children: hiddenMain.root.group.children.map((child) =>
            child.kind === "pane" ? { kind: "pane", pane: { ...child.pane, hidden: true } } : child,
          ),
        },
      },
    };
    const restored = restoreWorkspaceLayout(hiddenSide, null, createNodeIdFactory());
    expect(findPaneById(restored.root, "main")?.hidden).toBeUndefined();
    expect(restored.focusedPaneId).toBe("main");

    expect(
      closePaneInLayout({
        layout: createDefaultLayout(),
        paneId: "main",
        explorerSidebarPaneId: null,
      }),
    ).toBeNull();
  });

  it("reconciles hydrated agents and terminals while preserving the pinned and hidden rules", () => {
    let layout = createTab(
      createWorkspaceLayoutWithExplorerSidebar(),
      { kind: "agent", agentId: "stale-agent" },
      "stale-agent-tab",
    );
    layout = createTab(
      layout,
      { kind: "terminal", terminalId: "stale-terminal" },
      "stale-terminal-tab",
    );

    const reconciled = reconcileWorkspaceTabs(
      {
        layout,
        pinnedAgentIds: new Set(["pinned-agent"]),
        hiddenAgentIds: new Set(["hidden-agent"]),
        explorerSidebarPaneId: "explorer",
      },
      {
        agentsHydrated: true,
        terminalsHydrated: true,
        activeAgentIds: ["visible-agent", "hidden-agent"],
        autoOpenAgentIds: ["visible-agent", "hidden-agent", "pinned-agent"],
        knownTerminalIds: ["live-terminal"],
        standaloneTerminalIds: ["live-terminal"],
      },
    );

    const targets = collectAllTabs(reconciled.layout.root).map((tab) => tab.target);
    expect(targets).toContainEqual({ kind: "agent", agentId: "visible-agent" });
    expect(targets).toContainEqual({ kind: "agent", agentId: "pinned-agent" });
    expect(targets).toContainEqual({ kind: "terminal", terminalId: "live-terminal" });
    expect(targets).not.toContainEqual({ kind: "agent", agentId: "stale-agent" });
    expect(targets).not.toContainEqual({ kind: "terminal", terminalId: "stale-terminal" });
    expect(targets).not.toContainEqual({ kind: "agent", agentId: "hidden-agent" });
  });

  it("keeps the Explorer pane and rebuilds a usable canvas when all ordinary panes are hidden", () => {
    const layout = createWorkspaceLayoutWithExplorerSidebar();
    if (layout.root.kind !== "group") throw new Error("Expected the Explorer split group");
    const hiddenBoth: WorkspaceLayout = {
      ...layout,
      root: {
        kind: "group",
        group: {
          ...layout.root.group,
          children: layout.root.group.children.map((child) =>
            child.kind === "pane" ? { kind: "pane", pane: { ...child.pane, hidden: true } } : child,
          ),
        },
      },
    };

    const restored = restoreWorkspaceLayout(hiddenBoth, "explorer", createNodeIdFactory());
    const visiblePanes = collectAllPanes(restored.root).filter((pane) => pane.hidden !== true);
    expect(visiblePanes).toHaveLength(1);
    expect(visiblePanes[0]?.id).not.toBe("explorer");
    expect(restored.focusedPaneId).toBe(visiblePanes[0]?.id);
  });
});
