import { describe, expect, it } from "vitest";
import type { StateStorage } from "zustand/middleware";
import type { WorkspaceTab } from "@/workspace-tabs/model";
import {
  collectAllTabs,
  createWorkspaceLayoutStore,
  type WorkspaceLayoutStore,
} from "./workspace-layout-store";
import type { WorkspaceLayoutNodeIdPrefix } from "./workspace-layout-ids";

const workspaceA = "server-ag:workspace-a";
const workspaceB = "server-ag:workspace-b";

function createIds() {
  let nodeIndex = 0;
  let focusIndex = 0;
  return {
    createNodeId: (prefix: WorkspaceLayoutNodeIdPrefix) => `${prefix}-ag-${++nodeIndex}`,
    createFocusRestorationToken: () => `focus-ag-${++focusIndex}`,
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

async function hydrate(
  storage: StateStorage,
): Promise<ReturnType<typeof createWorkspaceLayoutStore>> {
  const store = createWorkspaceLayoutStore(createIds(), storage);
  await store.persist.rehydrate();
  return store;
}

function requireId(id: string | null): string {
  if (!id) throw new Error("Expected a workspace layout id");
  return id;
}

function tabTargets(store: WorkspaceLayoutStore, workspaceKey: string): WorkspaceTab["target"][] {
  return collectAllTabs(store.layoutByWorkspace[workspaceKey].root).map((tab) => tab.target);
}

describe("workspace layout store upstream AG behavior", () => {
  it("restores persisted layouts while dropping transient pending opens and focus requests", async () => {
    const storage = createMemoryStorage();
    const source = await hydrate(storage);
    const sourceState = source.getState();
    const agentTab = requireId(
      sourceState.openTab({
        workspaceKey: workspaceA,
        target: { kind: "agent", agentId: "agent-a" },
        intent: "reveal",
      }),
    );
    sourceState.focusTab(workspaceA, agentTab);
    sourceState.deferOpenTab({
      workspaceKey: workspaceA,
      target: { kind: "file", path: "pending.md" },
      intent: "reveal",
    });

    expect(source.getState().focusRequest).toEqual({ workspaceKey: workspaceA, tabId: agentTab });
    expect(source.getState().pendingOpenByWorkspace[workspaceA]).toEqual({
      workspaceKey: workspaceA,
      target: { kind: "file", path: "pending.md" },
      intent: "reveal",
    });
    const persisted = JSON.parse(storage.values.get("workspace-layout-state") ?? "null") as {
      state: Record<string, unknown>;
    };
    expect(persisted.state).not.toHaveProperty("pendingOpenByWorkspace");
    expect(persisted.state).not.toHaveProperty("focusRequest");

    const restored = await hydrate(storage);
    const restoredState = restored.getState();
    expect(tabTargets(restoredState, workspaceA)).toContainEqual({
      kind: "agent",
      agentId: "agent-a",
    });
    expect(restoredState.pendingOpenByWorkspace).toEqual({});
    expect(restoredState.focusRequest).toBeNull();
  });

  it("switches focus between workspaces using each workspace's remembered pane", async () => {
    const store = await hydrate(createMemoryStorage());
    const state = store.getState();
    const agentA = requireId(
      state.openTab({
        workspaceKey: workspaceA,
        target: { kind: "agent", agentId: "agent-a" },
        intent: "reveal",
      }),
    );
    const sidePane = requireId(state.ensureSidePane(workspaceA, { focus: false }));
    const terminalA = requireId(
      state.openTab({
        workspaceKey: workspaceA,
        target: { kind: "terminal", terminalId: "terminal-a" },
        intent: "background",
        placement: { mode: "pane", paneId: sidePane },
      }),
    );
    const agentB = requireId(
      state.openTab({
        workspaceKey: workspaceB,
        target: { kind: "agent", agentId: "agent-b" },
        intent: "reveal",
      }),
    );

    state.focusPane(workspaceA, sidePane);
    expect(store.getState().layoutByWorkspace[workspaceA].focusedPaneId).toBe(sidePane);
    expect(store.getState().focusRequest).toEqual({ workspaceKey: workspaceA, tabId: terminalA });

    state.focusWorkspace(workspaceB);
    expect(store.getState().focusRequest).toEqual({ workspaceKey: workspaceB, tabId: agentB });
    state.focusWorkspace(workspaceA);
    expect(store.getState().focusRequest).toEqual({ workspaceKey: workspaceA, tabId: terminalA });
    expect(store.getState().layoutByWorkspace[workspaceB].focusedPaneId).toBe("main");
    expect(agentA).toBe("agent_agent-a");

    const explorerPane = requireId(state.ensureExplorerSidebar(workspaceA));
    const beforeExplorerFocus = store.getState();
    state.focusPane(workspaceA, explorerPane);
    expect(store.getState()).toBe(beforeExplorerFocus);
    state.focusWorkspace("missing-workspace");
    expect(store.getState().focusRequest).toEqual({ workspaceKey: workspaceA, tabId: terminalA });
  });

  it("deduplicates repeated close requests and does not persist or notify after the first close", async () => {
    const storage = createMemoryStorage();
    const store = await hydrate(storage);
    const state = store.getState();
    const agentTab = requireId(
      state.openTab({
        workspaceKey: workspaceA,
        target: { kind: "agent", agentId: "agent-a" },
        intent: "reveal",
        pin: true,
      }),
    );
    const fileTab = requireId(
      state.openTab({
        workspaceKey: workspaceA,
        target: { kind: "file", path: "close-me.ts" },
        intent: "reveal",
      }),
    );
    let notifications = 0;
    const unsubscribe = store.subscribe(() => {
      notifications += 1;
    });
    storage.writes.length = 0;

    state.closeTabs(workspaceA, [
      { tabId: agentTab, unpinAgent: true, hideAgent: true },
      { tabId: agentTab, unpinAgent: true, hideAgent: true },
      { tabId: fileTab },
      { tabId: fileTab },
    ]);

    const afterFirstClose = store.getState();
    const writesAfterFirstClose = storage.writes.length;
    const notificationsAfterFirstClose = notifications;
    expect(tabTargets(afterFirstClose, workspaceA)).not.toContainEqual({
      kind: "agent",
      agentId: "agent-a",
    });
    expect(tabTargets(afterFirstClose, workspaceA)).not.toContainEqual({
      kind: "file",
      path: "close-me.ts",
    });
    expect(afterFirstClose.pinnedAgentIdsByWorkspace[workspaceA]).toBeUndefined();
    expect(afterFirstClose.hiddenAgentIdsByWorkspace[workspaceA]).toEqual(new Set(["agent-a"]));

    state.closeTab(workspaceA, agentTab);
    state.closeTabs(workspaceA, [{ tabId: agentTab }, { tabId: fileTab }]);

    expect(store.getState()).toBe(afterFirstClose);
    expect(storage.writes.length).toBe(writesAfterFirstClose);
    expect(notifications).toBe(notificationsAfterFirstClose);
    unsubscribe();
  });

  it("purges every workspace-owned slice, preserves another workspace, and is idempotent at boundaries", async () => {
    const storage = createMemoryStorage();
    const store = await hydrate(storage);
    const state = store.getState();
    state.openTab({
      workspaceKey: workspaceA,
      target: { kind: "agent", agentId: "agent-a" },
      intent: "reveal",
      pin: true,
    });
    state.ensureSidePane(workspaceA, { focus: false });
    state.resizeExplorerSidebar(workspaceA, 318);
    state.hideAgent(workspaceA, "agent-a");
    state.deferOpenTab({
      workspaceKey: workspaceA,
      target: { kind: "file", path: "deferred.ts" },
      intent: "reveal",
    });
    const focusToken = state.unfocusPane(workspaceA);
    expect(focusToken).toBe("focus-ag-1");
    const pullRequestTab = state.autoOpenPullRequestTab(workspaceA, () => ({
      placement: { mode: "prefer", paneId: "main" },
    }));
    expect(pullRequestTab).toBe("pull_request");
    state.openTab({
      workspaceKey: workspaceB,
      target: { kind: "file", path: "keep.ts" },
      intent: "reveal",
    });

    const beforeInvalidPurge = store.getState();
    const writesBeforeInvalidPurge = storage.writes.length;
    state.purgeWorkspace(" ");
    state.purgeWorkspace("missing-workspace");
    expect(store.getState()).toBe(beforeInvalidPurge);
    expect(storage.writes.length).toBe(writesBeforeInvalidPurge);

    const workspaceBLayout = store.getState().layoutByWorkspace[workspaceB];
    state.purgeWorkspace(workspaceA);
    const afterPurge = store.getState();
    const writesAfterPurge = storage.writes.length;
    expect(afterPurge.layoutByWorkspace[workspaceA]).toBeUndefined();
    expect(afterPurge.layoutByWorkspace[workspaceB]).toBe(workspaceBLayout);
    expect(afterPurge.pendingOpenByWorkspace[workspaceA]).toBeUndefined();
    expect(afterPurge.pinnedAgentIdsByWorkspace[workspaceA]).toBeUndefined();
    expect(afterPurge.hiddenAgentIdsByWorkspace[workspaceA]).toBeUndefined();
    expect(afterPurge.focusRestorationByWorkspace[workspaceA]).toBeUndefined();
    expect(afterPurge.sidePaneIdByWorkspace[workspaceA]).toBeUndefined();
    expect(afterPurge.explorerSidebarWidthByWorkspace[workspaceA]).toBeUndefined();
    expect(afterPurge.pullRequestTabAutoOpenedByWorkspace[workspaceA]).toBeUndefined();

    state.purgeWorkspace(workspaceA);
    expect(store.getState()).toBe(afterPurge);
    expect(storage.writes.length).toBe(writesAfterPurge);

    const restored = await hydrate(storage);
    expect(restored.getState().layoutByWorkspace[workspaceA]).toBeUndefined();
    expect(tabTargets(restored.getState(), workspaceB)).toContainEqual({
      kind: "file",
      path: "keep.ts",
    });
  });
});
