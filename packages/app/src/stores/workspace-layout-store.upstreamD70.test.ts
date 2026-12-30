import { afterAll, describe, expect, it, vi } from "vitest";
import type { WorkspaceTab } from "@/workspace-tabs/model";
import type { StateStorage } from "zustand/middleware";
import {
  collectAllPanes,
  collectAllTabs,
  createWorkspaceLayoutStore,
  findPaneById,
  resolveGroupSizes,
  resolveMainSplitTree,
  selectExplorerSidebarPaneId,
} from "./workspace-layout-store";
import type { WorkspaceLayoutNodeIdPrefix } from "./workspace-layout-ids";

vi.hoisted(async () => {
  const { indexedDB, IDBKeyRange } = await import("fake-indexeddb");
  vi.stubGlobal("indexedDB", indexedDB);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});
afterAll(() => {
  vi.unstubAllGlobals();
});

const storageKey = "workspace-layout-state";
const workspaceA = "server-main:workspace-a";
const workspaceB = "server-main:workspace-b";

function ids() {
  let node = 0;
  let focus = 0;
  return {
    createNodeId: (prefix: WorkspaceLayoutNodeIdPrefix) => `${prefix}-persist-${++node}`,
    createFocusRestorationToken: () => `focus-persist-${++focus}`,
  };
}

function memoryStorage() {
  const values = new Map<string, string>();
  const writes: string[] = [];
  const removals: string[] = [];
  const storage: StateStorage = {
    getItem: async (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      writes.push(key);
      values.set(key, value);
    },
    removeItem: (key) => {
      removals.push(key);
      values.delete(key);
    },
  };
  return { ...storage, values, writes, removals };
}

async function hydrate(storage: StateStorage) {
  const store = createWorkspaceLayoutStore(ids(), storage);
  await new Promise<void>((resolve) => {
    const unsubscribe = store.persist.onFinishHydration(() => {
      unsubscribe();
      resolve();
    });
  });
  return store;
}

function requireId(id: string | null) {
  if (!id) throw new Error("Expected layout action to return an ID");
  return id;
}

function legacyPane(id: string, tabs: WorkspaceTab[]) {
  return {
    kind: "pane",
    pane: { id, tabs, tabIds: tabs.map((tab) => tab.tabId), focusedTabId: tabs[0].tabId },
  };
}

describe("workspace layout store upstream D70 persistence", () => {
  it("round-trips independent workspaces with pane geometry, tab state, and focus restoration", async () => {
    const storage = memoryStorage();
    const store = await hydrate(storage);
    const source = store.getState();
    const agentA = source.openTab({
      workspaceKey: workspaceA,
      target: { kind: "agent", agentId: "agent-a" },
      intent: "reveal",
    });
    const paneA = source.splitPaneEmpty(workspaceA, {
      targetPaneId: "main",
      position: "right",
      newPaneShare: 0.35,
      focus: false,
    });
    const terminalA = source.openTab({
      workspaceKey: workspaceA,
      target: { kind: "terminal", terminalId: "terminal-a" },
      intent: "background",
      placement: { mode: "pane", paneId: requireId(paneA) },
      state: { scrollTop: 123, command: "echo persisted" },
    });
    source.resizeExplorerSidebar(workspaceA, 333);
    source.setTabState(workspaceA, requireId(terminalA), {
      scrollTop: 456,
      command: "echo restored",
    });
    source.openTab({
      workspaceKey: workspaceB,
      target: { kind: "file", path: "notes.md" },
      intent: "reveal",
    });

    const token = source.unfocusPane(workspaceA);
    const parkedB = requireId(source.unfocusPane(workspaceB));
    source.restorePaneFocus(workspaceA, parkedB);
    source.focusWorkspace(workspaceB);
    expect(store.getState().layoutByWorkspace[workspaceB].focusedPaneId).toBe("main");
    expect(token).toBe("focus-persist-1");
    expect(store.getState().layoutByWorkspace[workspaceA]?.focusedPaneId).toBeNull();
    source.restorePaneFocus(workspaceA, requireId(token));
    expect(store.getState().layoutByWorkspace[workspaceA]?.focusedPaneId).toBe("main");
    source.restorePaneFocus(workspaceB, parkedB);
    expect(store.getState().focusRestorationByWorkspace).toEqual({});

    const restored = await hydrate(storage);
    const restoredState = restored.getState();
    const tabsA = restoredState.getWorkspaceTabs(workspaceA);
    const tabsB = restoredState.getWorkspaceTabs(workspaceB);
    expect(tabsA.map((tab) => tab.tabId).sort()).toEqual([
      "agent_agent-a",
      "changes_tree",
      "files",
      "terminal_terminal-a",
    ]);
    expect(tabsA.find((tab) => tab.tabId === "terminal_terminal-a")?.state).toEqual({
      scrollTop: 456,
      command: "echo restored",
    });
    expect(tabsB.map((tab) => tab.target)).toEqual([
      { kind: "file", path: "notes.md" },
      { kind: "files" },
      { kind: "changes_tree" },
    ]);
    expect(restoredState.explorerSidebarWidthByWorkspace[workspaceA]).toBe(333);
    expect(restoredState.layoutByWorkspace[workspaceA]?.focusedPaneId).toBe("main");
    expect(
      collectAllPanes(restoredState.layoutByWorkspace[workspaceA].root).map((pane) => pane.id),
    ).toEqual(["main", "pane-persist-1"]);
    expect(
      findPaneById(restoredState.layoutByWorkspace[workspaceA].root, requireId(paneA))?.tabIds,
    ).toEqual(["terminal_terminal-a"]);
    expect(agentA).toBe("agent_agent-a");
    const mainTree = resolveMainSplitTree(
      restoredState.layoutByWorkspace[workspaceA].root,
      selectExplorerSidebarPaneId(restoredState, workspaceA),
    );
    if (mainTree?.kind !== "group") throw new Error("Missing restored workspace split");
    expect(mainTree.group.direction).toBe("horizontal");
    expect(
      resolveGroupSizes(
        mainTree.group,
        restoredState.splitSizesByWorkspace[workspaceA][mainTree.group.id],
      ),
    ).toEqual([0.65, 0.35]);
    expect(collectAllTabs(mainTree).map((tab) => tab.tabId)).toEqual([
      "agent_agent-a",
      "terminal_terminal-a",
    ]);
    expect(restoredState.splitSizesByWorkspace[workspaceB]).toBeUndefined();
    expect(restoredState.focusRequest).toBeNull();
  });

  it("keeps pending opens workspace-local and consumes each one exactly once after hydration", async () => {
    const storage = memoryStorage();
    const store = await hydrate(storage);
    const state = store.getState();
    state.deferOpenTab({
      workspaceKey: workspaceA,
      target: { kind: "terminal", terminalId: "superseded" },
      intent: "reveal",
    });
    expect(
      state.deferOpenTab({
        workspaceKey: workspaceA,
        target: { kind: "agent", agentId: "deferred-a" },
        intent: "reveal",
      }),
    ).toBeNull();
    expect(
      state.deferOpenTab({
        workspaceKey: workspaceB,
        target: { kind: "terminal", terminalId: "deferred-b" },
        intent: "reveal",
      }),
    ).toBeNull();
    expect(Object.keys(store.getState().pendingOpenByWorkspace)).toEqual([workspaceA, workspaceB]);
    expect(state.consumePendingOpen("missing")).toBeNull();
    expect(state.consumePendingOpen(workspaceA)).toBe("agent_deferred-a");
    expect(state.consumePendingOpen(workspaceA)).toBeNull();
    expect(Object.keys(store.getState().pendingOpenByWorkspace)).toEqual([workspaceB]);
    const reloaded = await hydrate(storage);
    expect(reloaded.getState().pendingOpenByWorkspace).toEqual({});
    expect(reloaded.getState().consumePendingOpen(workspaceB)).toBeNull();
    expect(Object.keys(reloaded.getState().layoutByWorkspace)).toEqual([workspaceA]);
    expect(state.consumePendingOpen(workspaceB)).toBe("terminal_deferred-b");
    expect(state.consumePendingOpen(workspaceB)).toBeNull();
    expect(store.getState().pendingOpenByWorkspace).toEqual({});
    expect(state.getWorkspaceTabs(workspaceA).map((tab) => tab.target)).toContainEqual({
      kind: "agent",
      agentId: "deferred-a",
    });
    expect(state.getWorkspaceTabs(workspaceB).map((tab) => tab.target)).toContainEqual({
      kind: "terminal",
      terminalId: "deferred-b",
    });
  });

  it("rejects malformed workspace actions, preserves the layout, and purges all persisted workspace slices", async () => {
    const storage = memoryStorage();
    const store = await hydrate(storage);
    const defaultTargets = [{ kind: "new_tab" }, { kind: "files" }, { kind: "changes_tree" }];
    expect(
      store
        .getState()
        .getWorkspaceTabs(workspaceB)
        .map((tab) => tab.target),
    ).toEqual(defaultTargets);
    store.getState().openTab({
      workspaceKey: workspaceA,
      target: { kind: "agent", agentId: "agent-a" },
      intent: "reveal",
      pin: true,
    });
    const sideA = requireId(store.getState().ensureSidePane(workspaceA, { focus: false }));
    store.getState().resizeExplorerSidebar(workspaceA, 320);
    store.getState().openTab({
      workspaceKey: workspaceB,
      target: { kind: "agent", agentId: "agent-a" },
      intent: "reveal",
      pin: true,
    });
    store.getState().resizeExplorerSidebar(workspaceB, 470);
    store.getState().hideAgent(workspaceA, "agent-a");
    store.getState().deferOpenTab({
      workspaceKey: workspaceA,
      target: { kind: "file", path: "pending.md" },
      intent: "reveal",
    });
    store.getState().unfocusPane(workspaceA);
    const before = store.getState().getWorkspaceTabs(workspaceA);
    const writesBefore = storage.writes.length;
    expect(
      store.getState().openTab({
        workspaceKey: " ",
        target: { kind: "agent", agentId: "ignored" },
        intent: "reveal",
      }),
    ).toBeNull();
    store.getState().moveTabToPane(workspaceA, "missing-tab", "missing-pane");
    store
      .getState()
      .closeTabs(workspaceA, [{ tabId: "missing-tab", unpinAgent: true, hideAgent: true }]);
    expect(store.getState().getWorkspaceTabs(workspaceA)).toEqual(before);
    expect(storage.writes).toHaveLength(writesBefore);
    const beforePurge = store.getState();
    const layoutB = beforePurge.layoutByWorkspace[workspaceB];
    const targetsB = beforePurge.getWorkspaceTabs(workspaceB).map((tab) => tab.target);
    expect(targetsB).toEqual([
      { kind: "agent", agentId: "agent-a" },
      { kind: "files" },
      { kind: "changes_tree" },
    ]);
    expect(
      collectAllPanes(beforePurge.layoutByWorkspace[workspaceA].root).map((pane) => pane.id),
    ).toEqual(["main", sideA]);
    expect(beforePurge.sidePaneIdByWorkspace[workspaceA]).toBe(sideA);
    expect(beforePurge.hiddenAgentIdsByWorkspace[workspaceA]).toEqual(new Set(["agent-a"]));
    expect(beforePurge.pinnedAgentIdsByWorkspace[workspaceA]).toEqual(new Set(["agent-a"]));
    expect(beforePurge.explorerSidebarWidthByWorkspace[workspaceA]).toBe(320);
    expect(beforePurge.focusRestorationByWorkspace[workspaceA].restorePaneId).toBe("main");
    expect(beforePurge.pendingOpenByWorkspace[workspaceA]).toEqual({
      workspaceKey: workspaceA,
      target: { kind: "file", path: "pending.md" },
      intent: "reveal",
    });
    beforePurge.purgeWorkspace(workspaceA);
    const purged = store.getState();
    expect(purged.layoutByWorkspace).toEqual({ [workspaceB]: layoutB });
    expect(purged.layoutByWorkspace[workspaceB]).toBe(layoutB);
    expect(purged.getWorkspaceTabs(workspaceB).map((tab) => tab.target)).toEqual(targetsB);
    expect(purged.pinnedAgentIdsByWorkspace).toEqual({ [workspaceB]: new Set(["agent-a"]) });
    expect(purged.explorerSidebarWidthByWorkspace).toEqual({ [workspaceB]: 470 });
    expect(purged.sidePaneIdByWorkspace[workspaceA]).toBeUndefined();
    expect(purged.hiddenAgentIdsByWorkspace).toEqual({});
    expect(purged.focusRestorationByWorkspace).toEqual({});
    expect(purged.pendingOpenByWorkspace).toEqual({});
    const restored = (await hydrate(storage)).getState();
    expect(restored.explorerSidebarWidthByWorkspace).toEqual({ [workspaceB]: 470 });
    expect(restored.pinnedAgentIdsByWorkspace).toEqual({ [workspaceB]: new Set(["agent-a"]) });
    expect(restored.getWorkspaceTabs(workspaceB)).toEqual(collectAllTabs(layoutB.root));
    expect(restored.getWorkspaceTabs(workspaceA).map((tab) => tab.target)).toEqual(defaultTargets);
    expect(restored.sidePaneIdByWorkspace[workspaceA]).toBeUndefined();
    expect(Object.keys(restored.layoutByWorkspace)).toEqual([workspaceB]);
  });

  it("moves legacy dock content to the remembered side without creating an empty side in the other workspace", async () => {
    const storage = memoryStorage();
    const main = legacyPane("main", [
      { tabId: "agent_main", target: { kind: "agent", agentId: "main" }, createdAt: 1 },
    ]);
    const files: WorkspaceTab[] = [
      { tabId: "files", target: { kind: "files" }, createdAt: 2 },
      { tabId: "changes_tree", target: { kind: "changes_tree" }, createdAt: 3 },
    ];
    const file: WorkspaceTab = {
      tabId: "readme",
      target: { kind: "file", path: "README.md" },
      createdAt: 4,
      state: { scrollTop: 81 },
    };
    const side = legacyPane("tools", [
      { tabId: "terminal_shell", target: { kind: "terminal", terminalId: "shell" }, createdAt: 5 },
    ]);
    const dock = legacyPane("legacy", [
      ...files,
      file,
      { tabId: "review", target: { kind: "commit_diff", sha: "abc123" }, createdAt: 6 },
    ]);
    storage.values.set(
      storageKey,
      JSON.stringify({
        version: 1,
        state: {
          layoutByWorkspace: {
            [workspaceA]: {
              focusedPaneId: "legacy",
              root: {
                kind: "group",
                group: {
                  id: "row-a",
                  direction: "horizontal",
                  children: [main, side, dock],
                  sizes: [0.5, 0.3, 0.2],
                },
              },
            },
            [workspaceB]: {
              focusedPaneId: "legacy",
              root: {
                kind: "group",
                group: {
                  id: "row-b",
                  direction: "horizontal",
                  children: [main, legacyPane("legacy", files)],
                  sizes: [0.8, 0.2],
                },
              },
            },
          },
          explorerPaneIdByWorkspace: { [workspaceA]: "legacy", [workspaceB]: "legacy" },
          sidePaneIdByWorkspace: { [workspaceA]: "tools" },
          sidePanelRatioByWorkspace: { [workspaceA]: 0.25, [workspaceB]: 0.3 },
        },
      }),
    );
    const migrated = (await hydrate(storage)).getState();
    expect(storage.writes).toEqual([storageKey]);
    expect(migrated.explorerSidebarWidthByWorkspace).toEqual({
      [workspaceA]: 360,
      [workspaceB]: 432,
    });
    expect(migrated.sidePaneIdByWorkspace).toEqual({ [workspaceA]: "tools", [workspaceB]: null });
    const layoutA = migrated.layoutByWorkspace[workspaceA];
    expect(layoutA.focusedPaneId).toBe("tools");
    expect(findPaneById(layoutA.root, "tools")).toMatchObject({
      tabIds: ["terminal_shell", "readme"],
      focusedTabId: "terminal_shell",
    });
    expect(findPaneById(layoutA.root, "explorer")).toMatchObject({
      hidden: true,
      tabIds: ["files", "changes_tree"],
    });
    expect(migrated.getWorkspaceTabs(workspaceA).map((tab) => tab.tabId)).toEqual([
      "agent_main",
      "terminal_shell",
      "readme",
      "files",
      "changes_tree",
    ]);
    expect(migrated.layoutByWorkspace[workspaceB].focusedPaneId).toBe("main");
    expect(
      collectAllPanes(migrated.layoutByWorkspace[workspaceB].root).map((pane) => pane.id),
    ).toEqual(["main"]);
    const restored = (await hydrate(storage)).getState();
    expect(restored.getWorkspaceTabs(workspaceA).find((tab) => tab.tabId === "readme")).toEqual(
      file,
    );
    expect(restored.layoutByWorkspace).toEqual(migrated.layoutByWorkspace);
    expect(storage.writes).toEqual([storageKey]);
  });

  it.each([
    "{",
    JSON.stringify({ version: 2, state: { layoutByWorkspace: { broken: { root: null } } } }),
  ])("discards an invalid layout payload (%s) and restores the next valid save", async (raw) => {
    const storage = memoryStorage();
    storage.values.set(storageKey, raw);
    const store = await hydrate(storage);
    expect(storage.removals).toEqual([storageKey]);
    expect(storage.values.size).toBe(0);
    expect(store.getState().layoutByWorkspace).toEqual({});
    expect(
      store.getState().openTab({
        workspaceKey: workspaceA,
        target: { kind: "terminal", terminalId: "rescue" },
        intent: "reveal",
      }),
    ).toBe("terminal_rescue");
    expect(storage.writes).toEqual([storageKey]);
    const restored = (await hydrate(storage)).getState();
    expect(findPaneById(restored.layoutByWorkspace[workspaceA].root, "main")).toMatchObject({
      tabIds: ["terminal_rescue"],
      focusedTabId: "terminal_rescue",
    });
    expect(storage.removals).toEqual([storageKey]);
  });
});
