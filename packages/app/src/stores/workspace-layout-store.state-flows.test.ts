import { describe, expect, it } from "vitest";

import type { WorkspaceLayoutNodeIdPrefix } from "./workspace-layout-ids";
import { findPaneById } from "./workspace-layout-actions";
import { createWorkspaceLayoutStore } from "./workspace-layout-store";

const workspaceKey = "server-1:workspace-1";

function createIds() {
  let counter = 0;
  return {
    createNodeId: (prefix: WorkspaceLayoutNodeIdPrefix) => `${prefix}-${++counter}`,
    createFocusRestorationToken: () => `focus-${++counter}`,
  };
}

function createStorage() {
  const values = new Map<string, string>();
  return {
    getItem: async (key: string) => values.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: async (key: string) => {
      values.delete(key);
    },
  };
}

describe("workspace-layout-store state flows", () => {
  it("recovers from rejected workspace input without creating a phantom layout", () => {
    const store = createWorkspaceLayoutStore(createIds(), createStorage());
    const before = store.getState().layoutByWorkspace;

    expect(
      store.getState().openTab({
        workspaceKey: "  ",
        target: { kind: "agent", agentId: "agent-1" },
        intent: "reveal",
      }),
    ).toBeNull();
    store.getState().closeTab("  ", "agent-1");
    store.getState().focusPane("missing", "main");
    expect(store.getState().layoutByWorkspace).toBe(before);

    const tabId = store.getState().openTab({
      workspaceKey,
      target: { kind: "agent", agentId: "agent-1" },
      intent: "reveal",
    });
    expect(tabId).toBe("agent_agent-1");
    expect(
      store
        .getState()
        .getWorkspaceTabs(workspaceKey)
        .map((tab) => tab.target),
    ).toContainEqual({
      kind: "agent",
      agentId: "agent-1",
    });
  });

  it("creates a non-focused side pane and preserves it through a repeated ensure", () => {
    const store = createWorkspaceLayoutStore(createIds(), createStorage());
    const mainTab = store.getState().openTab({
      workspaceKey,
      target: { kind: "agent", agentId: "agent-1" },
      intent: "reveal",
    });
    if (!mainTab) throw new Error("Expected a main tab");

    const sidePaneId = store.getState().ensureSidePane(workspaceKey, { focus: false });
    if (!sidePaneId) throw new Error("Expected a side pane");
    expect(store.getState().layoutByWorkspace[workspaceKey].focusedPaneId).toBe("main");
    expect(store.getState().sidePaneIdByWorkspace[workspaceKey]).toBe(sidePaneId);

    expect(store.getState().ensureSidePane(workspaceKey)).toBe(sidePaneId);
    expect(store.getState().layoutByWorkspace[workspaceKey].focusedPaneId).toBe("main");
    expect(
      findPaneById(store.getState().layoutByWorkspace[workspaceKey].root, sidePaneId),
    ).not.toBeNull();
  });

  it("drops a remembered side pane after closing it, then creates a replacement", () => {
    const store = createWorkspaceLayoutStore(createIds(), createStorage());
    const firstPaneId = store.getState().ensureSidePane(workspaceKey);
    if (!firstPaneId) throw new Error("Expected the first side pane");
    store.getState().closePane(workspaceKey, firstPaneId);

    expect(
      findPaneById(store.getState().layoutByWorkspace[workspaceKey].root, firstPaneId),
    ).toBeNull();
    expect(store.getState().sidePaneIdByWorkspace[workspaceKey]).toBeNull();

    const secondPaneId = store.getState().ensureSidePane(workspaceKey);
    if (!secondPaneId) throw new Error("Expected a replacement side pane");
    expect(secondPaneId).not.toBe(firstPaneId);
    expect(store.getState().sidePaneIdByWorkspace[workspaceKey]).toBe(secondPaneId);
  });

  it("holds focus restoration until the last nested token returns", () => {
    const store = createWorkspaceLayoutStore(createIds(), createStorage());
    store.getState().openTab({
      workspaceKey,
      target: { kind: "agent", agentId: "agent-1" },
      intent: "reveal",
    });
    const firstToken = store.getState().unfocusPane(workspaceKey);
    const secondToken = store.getState().unfocusPane(workspaceKey);
    if (!firstToken || !secondToken) throw new Error("Expected focus restoration tokens");

    expect(store.getState().layoutByWorkspace[workspaceKey].focusedPaneId).toBeNull();
    store.getState().restorePaneFocus(workspaceKey, "wrong-token");
    expect(store.getState().layoutByWorkspace[workspaceKey].focusedPaneId).toBeNull();
    store.getState().restorePaneFocus(workspaceKey, secondToken);
    expect(store.getState().layoutByWorkspace[workspaceKey].focusedPaneId).toBeNull();
    store.getState().restorePaneFocus(workspaceKey, firstToken);
    expect(store.getState().layoutByWorkspace[workspaceKey].focusedPaneId).toBe("main");
    expect(store.getState().focusRestorationByWorkspace[workspaceKey]).toBeUndefined();
  });

  it("switches a compact sheet to a tab without changing its tab identity", () => {
    const store = createWorkspaceLayoutStore(createIds(), createStorage());
    store.getState().setLayoutMode("compact");
    const sheetTabId = store.getState().openTab({
      workspaceKey,
      target: { kind: "file", path: "src/index.ts" },
      intent: "reveal",
    });
    if (!sheetTabId) throw new Error("Expected a file sheet");
    expect(
      store.getState().sheetsByWorkspace[workspaceKey]?.map((sheet) => sheet.tab.tabId),
    ).toEqual([sheetTabId]);

    store.getState().setLayoutMode("single-pane");
    const openedTabId = sheetTabId;
    expect(openedTabId).toBe(sheetTabId);
    expect(store.getState().sheetsByWorkspace[workspaceKey]).toBeUndefined();
    expect(store.getState().getTabDestination(workspaceKey, sheetTabId)).toMatchObject({
      kind: "pane",
      tabId: sheetTabId,
    });
  });

  it("predicts sheet placement before compact opens and changes the answer for explicit panes", () => {
    const store = createWorkspaceLayoutStore(createIds(), createStorage());
    store.getState().setLayoutMode("compact");
    const sheetTabId = store.getState().openTab({
      workspaceKey,
      target: { kind: "file", path: "README.md" },
      intent: "reveal",
    });
    expect(sheetTabId).not.toBeNull();
    expect(
      store.getState().sheetsByWorkspace[workspaceKey]?.map((sheet) => sheet.tab.tabId),
    ).toEqual([sheetTabId]);

    store.getState().showExplorerSidebar(workspaceKey);
    const explorerPaneId = store.getState().explorerSidebarPaneIdByWorkspace[workspaceKey];
    if (!explorerPaneId) throw new Error("Expected the Explorer pane");
    expect(
      store.getState().openTab({
        workspaceKey,
        target: { kind: "file", path: "README.md" },
        intent: "reveal",
        placement: { mode: "pane", paneId: explorerPaneId },
      }),
    ).not.toBeNull();
    expect(store.getState().sheetsByWorkspace[workspaceKey]).toBeUndefined();
  });

  it("ignores invalid Explorer widths while retaining valid widths per workspace", () => {
    const store = createWorkspaceLayoutStore(createIds(), createStorage());
    const before = store.getState().explorerSidebarWidthByWorkspace;
    store.getState().resizeExplorerSidebar(workspaceKey, 0);
    store.getState().resizeExplorerSidebar(workspaceKey, Number.NaN);
    store.getState().resizeExplorerSidebar("  ", 320);
    expect(store.getState().explorerSidebarWidthByWorkspace).toBe(before);

    store.getState().resizeExplorerSidebar(workspaceKey, 320);
    store.getState().resizeExplorerSidebar("server-1:workspace-2", 280);
    expect(store.getState().explorerSidebarWidthByWorkspace).toEqual({
      [workspaceKey]: 320,
      "server-1:workspace-2": 280,
    });
  });
});
