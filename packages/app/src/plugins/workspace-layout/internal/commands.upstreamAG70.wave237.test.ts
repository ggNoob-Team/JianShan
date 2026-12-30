import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import type { PluginTabLocation } from "@getpaseo/plugin/client";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import type { ResolvedPanel } from "./panels";
import {
  closePane,
  closeTab,
  focusTab,
  hideExplorer,
  moveTab,
  openTab,
  showExplorer,
  toggleExplorer,
} from "./commands";

const closeWorkspaceTab = vi.hoisted(() => vi.fn(async () => true));
const closeWorkspacePane = vi.hoisted(() => vi.fn(async () => true));
const revealWorkspaceTab = vi.hoisted(() => vi.fn());
const revealWorkspaceExplorerEntry = vi.hoisted(() => vi.fn());
const showExplorerSidebar = vi.hoisted(() => vi.fn(() => "explorer"));
const hideExplorerSidebar = vi.hoisted(() => vi.fn());
const toggleExplorerSidebar = vi.hoisted(() => vi.fn());

vi.hoisted(async () => {
  const { indexedDB, IDBKeyRange } = await import("fake-indexeddb");
  vi.stubGlobal("indexedDB", indexedDB);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});

afterAll(() => vi.unstubAllGlobals());

vi.mock("@/workspace-tabs/close", () => ({ closeWorkspaceTab, closeWorkspacePane }));
vi.mock("@/workspace-tabs/navigation", () => ({ revealWorkspaceTab }));
vi.mock("@/file-explorer/workspace-tree", () => ({ revealWorkspaceExplorerEntry }));
vi.mock("@/workspace-tabs/explorer-sidebar", () => ({
  showExplorerSidebar,
  hideExplorerSidebar,
  toggleExplorerSidebar,
}));
vi.mock("@/navigation/workspace-route-navigation", () => ({
  getFocusedWorkspaceSelection: () => null,
}));
vi.mock("./panels", () => ({
  describePanel: () => ({ panelId: "file" }),
  panelLocations: () => ["workspace", "explorer"],
}));

const workspace = {
  serverId: "host-commands",
  workspaceId: "workspace-commands",
  key: "host-commands:workspace-commands",
  directory: "/repo/commands",
};
const fileTarget: WorkspaceTabTarget = { kind: "file", path: "src/main.ts" };
const panel: ResolvedPanel = { panelId: "file", target: fileTarget, revealPath: "src/main.ts" };

afterEach(() => {
  useWorkspaceLayoutStore.getState().purgeWorkspace(workspace.key);
  closeWorkspaceTab.mockClear();
  closeWorkspacePane.mockClear();
  revealWorkspaceTab.mockClear();
  revealWorkspaceExplorerEntry.mockClear();
  showExplorerSidebar.mockClear();
  hideExplorerSidebar.mockClear();
  toggleExplorerSidebar.mockClear();
});

it("opens and focuses a panel through the public command boundary", () => {
  const location: PluginTabLocation = openTab(workspace, panel);

  expect(location.tabId).toBe("file_src/main.ts");
  expect(location.paneId).toBe("main");
  expect(revealWorkspaceTab).toHaveBeenCalledWith(workspace.key, location.tabId, {
    overlays: "keep",
  });
  expect(revealWorkspaceExplorerEntry).toHaveBeenCalledWith(
    { workspace, workspaceRoot: workspace.directory },
    "src/main.ts",
  );

  focusTab(workspace, location.tabId);
  expect(revealWorkspaceTab).toHaveBeenCalledTimes(2);
  expect(revealWorkspaceTab).toHaveBeenLastCalledWith(workspace.key, location.tabId, {
    overlays: "keep",
  });
});

it("dispatches close and explorer commands, while invalid moves and unknown panes fail safely", async () => {
  const location = openTab(workspace, panel, { intent: "background" });
  closeTab(workspace, location.tabId);
  expect(closeWorkspaceTab).toHaveBeenCalledWith(workspace.key, location.tabId);

  const before = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspace.key];
  closePane(workspace, "missing-pane");
  expect(useWorkspaceLayoutStore.getState().layoutByWorkspace[workspace.key]).toBe(before);
  expect(closeWorkspacePane).not.toHaveBeenCalled();

  expect(() => moveTab(workspace, "missing-tab", { type: "focused" })).toThrow(
    'Tab "missing-tab" is not open',
  );
  await Promise.resolve();
});

it("routes Explorer visibility commands to the overlay owner and preserves cleanup boundaries", () => {
  showExplorer(workspace);
  hideExplorer(workspace);
  toggleExplorer(workspace);

  expect(showExplorerSidebar).toHaveBeenCalledWith({
    isCompact: false,
    workspaceKey: workspace.key,
    overlays: "keep",
  });
  expect(hideExplorerSidebar).toHaveBeenCalledWith({
    isCompact: false,
    workspaceKey: workspace.key,
    overlays: "keep",
  });
  expect(toggleExplorerSidebar).toHaveBeenCalledWith({
    isCompact: false,
    workspaceKey: workspace.key,
    overlays: "keep",
  });
});
