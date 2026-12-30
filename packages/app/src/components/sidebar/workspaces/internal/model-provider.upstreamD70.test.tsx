/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { useLocalSearchParams, usePathname } from "expo-router";
import { type ReactNode } from "react";
import { I18nextProvider } from "react-i18next";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { getHostRuntimeStore, HostRuntimeStore } from "@/runtime/host-runtime";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { useSidebarCollapsedSectionsStore } from "@/stores/sidebar-collapsed-sections-store";
import { useSidebarOrderStore } from "@/stores/sidebar-order-store";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { seedSessionWorkspaces } from "@/test/seed-session";
import {
  SidebarModelProvider,
  useIsSidebarRowSelected,
  useSidebarDisplayModel,
  useSidebarEntriesMap,
  useSidebarListMeta,
  useSidebarModel,
  useSidebarModelStores,
  useSidebarRowShortcut,
  useSidebarVisualSnapshot,
  useSidebarWorkspaceEntry,
} from "./model-provider";
import { collectVisibleKeys } from "./projection";

vi.hoisted(async () => {
  const { indexedDB, IDBKeyRange } = await import("fake-indexeddb");
  vi.stubGlobal("indexedDB", indexedDB);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});

// Count live leases rather than effect invocations: a filter can replace an entire set of leases.
class SidebarRuntime extends HostRuntimeStore {
  readonly demand = new Map<string, number>();
  hostListeners = 0;

  acquireDirectoryDemand(serverId: string) {
    const release = super.acquireDirectoryDemand(serverId);
    this.demand.set(serverId, (this.demand.get(serverId) ?? 0) + 1);
    return () => {
      release();
      const count = this.demand.get(serverId);
      if (!count) throw new Error(`Already released ${serverId}`);
      if (count === 1) this.demand.delete(serverId);
      else this.demand.set(serverId, count - 1);
    };
  }

  subscribeHostList(listener: () => void) {
    const release = super.subscribeHostList(listener);
    this.hostListeners += 1;
    return () => {
      release();
      this.hostListeners -= 1;
    };
  }
}

const storage = new Map([["@paseo:e2e", "offline"]]);
const runtime = new SidebarRuntime({
  storage: {
    getItem: async (key) => storage.get(key) ?? null,
    setItem: async (key, value) => {
      storage.set(key, value);
    },
    removeItem: async (key) => {
      storage.delete(key);
    },
  },
  deps: {
    getClientId: async () => "sidebar-fixture",
    createClient: () => {
      throw new Error("No transport for cached hosts");
    },
    connectToDaemon: async () => {
      throw new Error("Host is offline");
    },
  },
  revokePushNotifications: async () => {},
  onHostTrustReset: () => {},
});

beforeAll(async () => {
  vi.stubGlobal("__paseoHostRuntimeStore", runtime);
  expect(getHostRuntimeStore()).toBe(runtime);
  await runtime.boot();
});
afterEach(async () => {
  cleanup();
  for (const host of runtime.getHosts()) await runtime.removeHost(host.serverId);
  vi.mocked(usePathname).mockReturnValue("/");
  vi.mocked(useLocalSearchParams).mockReturnValue({});
  useSidebarViewStore.setState(useSidebarViewStore.getInitialState());
  useSidebarOrderStore.setState(useSidebarOrderStore.getInitialState());
  useSidebarCollapsedSectionsStore.setState(useSidebarCollapsedSectionsStore.getInitialState());
  useKeyboardShortcutsStore.getState().resetModifiers();
});
afterAll(() => {
  runtime.dispose();
  vi.unstubAllGlobals();
});

const east = "east";
const west = "west";
const eastMain = "east:main";
const westMain = "west:main";
const view = useSidebarViewStore.getState();
const order = useSidebarOrderStore.getState();

function row(
  id: string,
  project: string | null,
  day: number,
  extra: Partial<WorkspaceDescriptor> = {},
): WorkspaceDescriptor {
  return {
    id,
    name: id,
    projectId: project,
    projectDisplayName: project,
    projectRootPath: project ? `/repo/${project}` : null,
    projectKind: project ? "git" : null,
    workspaceDirectory: `/checkouts/${id}`,
    workspaceKind: "worktree",
    createdAt: new Date(Date.UTC(2026, 10, day)),
    lastUserMessageAt: null,
    status: "done",
    statusEnteredAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
    ...extra,
  };
}

function publish(serverId: string, rows: WorkspaceDescriptor[]) {
  seedSessionWorkspaces(serverId, new Map(rows.map((item) => [item.id, item])));
  useSessionStore.getState().setHasHydratedWorkspaces(serverId, true);
  useSessionStore.getState().setHasWorkspaceDirectorySnapshot(serverId, true);
}

async function register(serverId: string, rows: WorkspaceDescriptor[]) {
  await runtime.upsertDirectConnection({
    serverId,
    label: serverId,
    endpoint: `${serverId}.offline:6767`,
  });
  publish(serverId, rows);
}

function mountSidebar() {
  const options = { active: true, keyboardNavigationActive: false, readEntries: true };
  const hook = renderHook(
    () => {
      const stores = useSidebarModelStores();
      const visual = useSidebarVisualSnapshot();
      const display = useSidebarDisplayModel();
      const meta = useSidebarListMeta();
      const entries = useSidebarEntriesMap(meta.entriesStore, options.readEntries);
      const eastEntry = useSidebarWorkspaceEntry(eastMain);
      const eastSelected = useIsSidebarRowSelected(eastMain);
      const westSelected = useIsSidebarRowSelected(westMain);
      const eastShortcut = useSidebarRowShortcut(eastMain);
      const { shortcutModel } = useSidebarModel();
      return {
        stores,
        visual,
        display,
        meta,
        entries,
        eastEntry,
        eastSelected,
        westSelected,
        eastShortcut,
        shortcuts: shortcutModel.shortcutTargets.map(
          ({ serverId, workspaceId }) => `${serverId}:${workspaceId}`,
        ),
      };
    },
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <I18nextProvider i18n={i18n}>
          <SidebarModelProvider
            active={options.active}
            keyboardNavigationActive={options.keyboardNavigationActive}
          >
            {children}
          </SidebarModelProvider>
        </I18nextProvider>
      ),
    },
  );
  const visible = () =>
    collectVisibleKeys(
      hook.result.current.visual.projection.sections,
      hook.result.current.stores.selectionStore.getEffectiveKey(),
    );
  return { ...hook, visible, options };
}

describe("sidebar provider across cached host and view changes", () => {
  it("temporarily deactivates unavailable project and label filters, then restores their intersection when the host returns", async () => {
    await register(east, [
      row("main", "api", 2, { labels: ["Review"] }),
      row("worker", "api", 3, { background: true, labels: ["Review"] }),
      row("local", null, 1),
    ]);
    await register(west, [row("main", "docs", 4), row("notes", null, 2)]);
    const { result, visible, unmount } = mountSidebar();
    expect(result.current.meta.isInitialLoad).toBe(false);
    expect(visible()).toEqual(["west:notes", "east:local", eastMain, westMain]);
    act(() => {
      view.toggleProjectFilter("api");
      view.toggleLabelFilter("Review");
    });
    expect(result.current.display.allProjects.map((project) => project.viewKey)).toEqual([
      "api",
      "docs",
    ]);
    expect(result.current.display.resolvedProjectFilters).toEqual(["api"]);
    expect(result.current.display.resolvedLabelFilter).toEqual({ labels: ["review"] });
    expect(visible()).toEqual([eastMain]);
    act(() => {
      view.toggleBackground();
    });
    expect(visible()).toEqual(["east:worker", eastMain]);
    act(() => {
      view.toggleHostFilter(west);
    });
    expect(runtime.demand).toEqual(new Map([[west, 1]]));
    expect(result.current.display.resolvedProjectFilters).toEqual([]);
    expect(result.current.display.resolvedLabelFilter).toEqual({ labels: [] });
    expect(useSidebarViewStore.getState().projectFilters).toEqual(["api"]);
    expect(visible()).toEqual(["west:notes", westMain]);
    expect(result.current.eastEntry).toBeUndefined();
    act(() => {
      view.clearHostFilters();
    });
    expect(result.current.shortcuts).toEqual(["east:worker", eastMain]);
    expect(result.current.display.resolvedProjectFilters).toEqual(["api"]);
    expect(result.current.display.resolvedLabelFilter).toEqual({ labels: ["review"] });
    act(() => {
      view.toggleProjectFilter("api");
      view.toggleProjectFilter("docs");
    });
    expect(
      result.current.visual.projection.sections.flatMap((section) => section.body),
    ).toContainEqual({ kind: "empty", view: "clearFilters" });
    expect(result.current.entries.size).toBe(0);
    expect(result.current.shortcuts).toEqual([]);
    act(() => {
      view.focusHost(east);
    });
    expect(visible()).toEqual(["east:local", "east:worker", eastMain]);
    expect(runtime.demand).toEqual(new Map([[east, 1]]));
    unmount();
    expect(runtime.demand.size).toBe(0);
    expect(runtime.hostListeners).toBe(0);
  });

  it("reconciles removed host filters and tracks a replacement host without mixing same-id rows or retaining directory leases", async () => {
    await register(east, [row("main", "shared", 2, { title: "east branch" })]);
    await register(west, [row("main", "shared", 1, { title: "west branch" })]);
    const { result, visible, options, rerender, unmount } = mountSidebar();
    act(() => {
      view.setGroupMode("host");
      order.setHostOrder([west, east]);
      useKeyboardShortcutsStore.setState({ showShortcutBadges: true });
    });
    expect(visible()).toEqual([westMain, eastMain]);
    expect(result.current.eastShortcut).toBe(2);
    expect(result.current.display.allProjects.map((project) => project.viewKey)).toEqual([
      "shared",
    ]);
    act(() => {
      view.toggleHostFilter(west);
    });
    expect(result.current.shortcuts).toEqual([westMain]);
    expect(runtime.demand).toEqual(new Map([[west, 1]]));
    await act(async () => {
      await runtime.removeHost(west);
    });
    expect(useSidebarViewStore.getState().hostFilters).toEqual([]);
    expect(result.current.eastShortcut).toBe(1);
    expect(visible()).toEqual([eastMain]);
    expect(runtime.demand).toEqual(new Map([[east, 1]]));
    options.active = false;
    rerender();
    expect(runtime.demand.size).toBe(0);
    await act(async () => {
      await register(west, [row("main", "shared", 5, { title: "new checkout" })]);
    });
    expect(result.current.entries.get(westMain)?.title).toBe("new checkout");
    expect(result.current.eastEntry?.title).toBe("east branch");
    expect(visible()).toEqual([westMain, eastMain]);
    expect(runtime.demand.size).toBe(0);
    options.keyboardNavigationActive = true;
    rerender();
    expect(runtime.demand).toEqual(
      new Map([
        [east, 1],
        [west, 1],
      ]),
    );
    act(() => {
      view.focusHost(east);
    });
    expect(result.current.shortcuts).toEqual([eastMain]);
    expect(result.current.eastShortcut).toBe(1);
    expect(visible()).toEqual([westMain, eastMain]);
    options.active = true;
    rerender();
    expect(visible()).toEqual([eastMain]);
    expect(runtime.demand).toEqual(new Map([[east, 1]]));
    unmount();
    expect(runtime.demand.size).toBe(0);
    expect(runtime.hostListeners).toBe(0);
  });

  it("keeps the manual sequence across a fold and resets Show more only at arrangement boundaries", async () => {
    const names = ["one", "two", "three", "four", "five", "six", "seven", "eight", "main"];
    const manual = names.map((id) => `east:${id}`);
    await register(
      east,
      names.map((id, index) => row(id, "repo", index + 1)),
    );
    view.setWorkspaceSort("manual");
    order.setWorkspaceOrder("repo", manual);
    vi.mocked(useLocalSearchParams).mockReturnValue({ serverId: east, workspaceId: "main" });
    const { result, visible, rerender } = mountSidebar();
    expect(result.current.eastSelected).toBe(false);
    expect(result.current.stores.selectionStore.getRawServerId()).toBe(east);
    expect(visible()).toEqual(manual.slice(0, 7));
    act(() => {
      result.current.stores.toggleExpanded("repo");
    });
    expect(visible()).toEqual(manual);
    expect(result.current.visual.scrollResetVersion).toBe(0);
    vi.mocked(usePathname).mockReturnValue("/h/east/workspace/main");
    rerender();
    act(() => {
      useSidebarCollapsedSectionsStore.getState().setProjectCollapsed("repo", true);
    });
    expect(result.current.eastSelected).toBe(true);
    expect(visible()).toEqual([eastMain]);
    expect(result.current.shortcuts).toEqual([]);
    act(() => {
      useSidebarCollapsedSectionsStore.getState().setProjectCollapsed("repo", false);
    });
    expect(visible()).toEqual(manual);
    act(() => {
      view.setGroupMode("none");
    });
    expect(result.current.visual.scrollResetVersion).toBe(1);
    expect(result.current.stores.expandedStore.getSnapshot().keys).toEqual(new Set());
    expect(visible()).toEqual(manual.toReversed().slice(0, 7));
    act(() => {
      view.setGroupMode("host");
    });
    expect(result.current.visual.scrollResetVersion).toBe(1);
    vi.mocked(usePathname).mockReturnValue("/");
    rerender();
    expect(result.current.eastSelected).toBe(true);
    act(() => {
      view.setGroupMode("project");
    });
    expect(result.current.visual.scrollResetVersion).toBe(2);
    expect(result.current.eastSelected).toBe(false);
    expect(visible()).toEqual(manual.slice(0, 7));
  });

  it("notifies a multi-row subscriber once per batch and detaches disabled maps and unsubscribed keys", async () => {
    await register(east, [row("main", "app", 1, { labels: ["fix"] }), row("next", "app", 2)]);
    await register(west, [row("main", "app", 3)]);
    const { result, options, rerender, visible } = mountSidebar();
    const { entriesStore, selectionStore } = result.current.stores;
    const both = vi.fn();
    const westOnly = vi.fn();
    const selection = vi.fn();
    const stopBoth = entriesStore.subscribeKeys([eastMain, "east:next"], both);
    const stopWest = entriesStore.subscribeKey(westMain, westOnly);
    const stopSelection = selectionStore.subscribeKeys([eastMain, westMain], selection);
    vi.mocked(usePathname).mockReturnValue("/h/east/workspace/main");
    rerender();
    vi.mocked(usePathname).mockReturnValue("/h/west/workspace/main");
    rerender();
    expect(result.current.westSelected).toBe(true);
    expect(result.current.eastSelected).toBe(false);
    expect(selection).toHaveBeenCalledTimes(2);
    stopSelection();
    options.readEntries = false;
    rerender();
    act(() =>
      publish(east, [
        row("main", "app", 1, { title: "fixed", labels: ["fix"] }),
        row("fresh", "app", 4),
      ]),
    );
    expect(both).toHaveBeenCalledTimes(1);
    expect(westOnly).toHaveBeenCalledTimes(0);
    expect(result.current.entries.size).toBe(0);
    expect(result.current.eastEntry?.title).toBe("fixed");
    expect(entriesStore.getEntry("east:next")).toBeUndefined();
    expect(visible()).toEqual(["east:fresh", westMain, eastMain]);
    stopBoth();
    stopWest();
    options.readEntries = true;
    vi.mocked(usePathname).mockReturnValue("/h/east/workspace/main");
    rerender();
    act(() => {
      view.toggleLabelFilter("fix");
    });
    expect([...result.current.entries.keys()]).toEqual([eastMain]);
    expect(result.current.shortcuts).toEqual([eastMain]);
    expect(selection).toHaveBeenCalledTimes(2);
    expect(both).toHaveBeenCalledTimes(1);
    expect(westOnly).toHaveBeenCalledTimes(0);
  });
});
