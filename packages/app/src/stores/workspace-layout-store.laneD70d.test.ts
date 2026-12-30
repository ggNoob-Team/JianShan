import { describe, expect, it } from "vitest";
import type { StateStorage } from "zustand/middleware";
import {
  collectAllTabs,
  createWorkspaceLayoutStore,
  findPaneById,
  type WorkspaceLayout,
} from "./workspace-layout-store";
import type { WorkspaceLayoutNodeIdPrefix } from "./workspace-layout-ids";

const workspaceKey = "server-lane:workspace-lane";

function createIds() {
  let nodeIndex = 0;
  let focusIndex = 0;
  return {
    createNodeId: (prefix: WorkspaceLayoutNodeIdPrefix) => `${prefix}-lane-${++nodeIndex}`,
    createFocusRestorationToken: () => `focus-lane-${++focusIndex}`,
  };
}

function createMemoryStorage(): StateStorage & { values: Map<string, string>; writes: string[] } {
  const values = new Map<string, string>();
  const writes: string[] = [];
  return {
    values,
    writes,
    getItem: async (key) => values.get(key) ?? null,
    setItem: async (key, value) => {
      writes.push(key);
      values.set(key, value);
    },
    removeItem: async (key) => {
      values.delete(key);
    },
  };
}

async function finishHydration(
  store: ReturnType<typeof createWorkspaceLayoutStore>,
): Promise<void> {
  await store.persist.rehydrate();
}

function activeAgentIds(layouts: Record<string, WorkspaceLayout>): string[] {
  const ids: string[] = [];
  for (const layout of Object.values(layouts)) {
    for (const tab of collectAllTabs(layout.root)) {
      if (tab.target.kind === "agent") ids.push(tab.target.agentId);
    }
  }
  return ids.sort();
}

describe("workspace layout store lane D workflows", () => {
  it("persists a multi-pane editing session and restores focus, state, and pane identity", async () => {
    const storage = createMemoryStorage();
    const source = createWorkspaceLayoutStore(createIds(), storage);
    await finishHydration(source);
    const state = source.getState();

    const agentTab = state.openTab({
      workspaceKey,
      target: { kind: "agent", agentId: "agent-1" },
      intent: "reveal",
    });
    expect(agentTab).toBe("agent_agent-1");
    const sidePaneId = state.ensureSidePane(workspaceKey, { focus: false });
    expect(sidePaneId).toBe("pane-lane-1");
    const terminalTab = state.openTab({
      workspaceKey,
      target: { kind: "terminal", terminalId: "terminal-1" },
      intent: "background",
      placement: { mode: "pane", paneId: sidePaneId ?? "missing" },
      state: { scrollTop: 42 },
    });
    expect(terminalTab).toBe("terminal_terminal-1");
    state.setTabState(workspaceKey, terminalTab ?? "missing", {
      scrollTop: 84,
      selection: "line-3",
    });
    state.resizeExplorerSidebar(workspaceKey, 320);
    expect(state.unfocusPane(workspaceKey)).toBe("focus-lane-1");
    expect(state.unfocusPane(workspaceKey)).toBe("focus-lane-2");
    state.restorePaneFocus(workspaceKey, "focus-lane-2");
    expect(source.getState().layoutByWorkspace[workspaceKey]?.focusedPaneId).toBeNull();
    state.restorePaneFocus(workspaceKey, "focus-lane-1");
    expect(source.getState().layoutByWorkspace[workspaceKey]?.focusedPaneId).toBe("main");

    await finishHydration(source);
    expect(storage.values.has("workspace-layout-state")).toBe(true);
    const restored = createWorkspaceLayoutStore(createIds(), storage);
    await finishHydration(restored);
    const restoredState = restored.getState();
    const restoredTabs = restoredState.getWorkspaceTabs(workspaceKey);
    expect(restoredTabs.map((tab) => tab.tabId).sort()).toEqual([
      "agent_agent-1",
      "changes_tree",
      "files",
      "terminal_terminal-1",
    ]);
    expect(restoredTabs.find((tab) => tab.tabId === "terminal_terminal-1")?.state).toEqual({
      scrollTop: 84,
      selection: "line-3",
    });
    expect(restoredState.explorerSidebarWidthByWorkspace[workspaceKey]).toBe(320);
    expect(restoredState.sidePaneIdByWorkspace[workspaceKey]).toBe("pane-lane-1");
    expect(
      findPaneById(restoredState.layoutByWorkspace[workspaceKey].root, "pane-lane-1"),
    ).not.toBeNull();
  });

  it("keeps public observers isolated across workspace changes and stops publishing after unsubscribe", () => {
    const store = createWorkspaceLayoutStore(createIds());
    const received: string[][] = [];
    const unsubscribe = store.subscribe((state) => {
      received.push(activeAgentIds(state.layoutByWorkspace));
    });

    store.getState().openTab({
      workspaceKey,
      target: { kind: "agent", agentId: "agent-a" },
      intent: "reveal",
    });
    store.getState().openTab({
      workspaceKey: "server-lane:other",
      target: { kind: "agent", agentId: "agent-b" },
      intent: "background",
    });
    expect(received).toEqual([["agent-a"], ["agent-a", "agent-b"]]);

    unsubscribe();
    const countAfterUnsubscribe = received.length;
    store.getState().closeTab(workspaceKey, "agent_agent-a");
    expect(received).toHaveLength(countAfterUnsubscribe);
  });

  it("recovers from invalid public actions before committing a valid replacement", () => {
    const store = createWorkspaceLayoutStore(createIds());
    const before = store.getState().layoutByWorkspace;

    expect(
      store.getState().openTab({
        workspaceKey: " ",
        target: { kind: "agent", agentId: "ignored" },
        intent: "reveal",
      }),
    ).toBeNull();
    expect(store.getState().replaceTab("missing", "missing", { kind: "files" })).toBeNull();
    store.getState().closePane("missing", "missing");
    store.getState().moveTabToPane("missing", "missing", "missing");
    expect(store.getState().layoutByWorkspace).toBe(before);

    const draft = store.getState().openTab({
      workspaceKey,
      target: { kind: "draft", draftId: "draft-1" },
      intent: "reveal",
    });
    expect(draft).toBe("draft-1");
    expect(store.getState().convertDraftToAgent(workspaceKey, draft ?? "missing", "agent-1")).toBe(
      "agent_agent-1",
    );
    expect(
      store
        .getState()
        .getWorkspaceTabs(workspaceKey)
        .map((tab) => tab.target),
    ).toEqual([{ kind: "agent", agentId: "agent-1" }, { kind: "files" }, { kind: "changes_tree" }]);
  });
});
