/** @vitest-environment jsdom */
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.assign(globalThis, { __DEV__: false, IS_REACT_ACT_ENVIRONMENT: true });
  if (typeof window !== "undefined") window.focus = () => {};
});
const switcherSession = vi.hoisted(() => {
  const state = {
    phase: "idle" as "idle" | "visible",
    items: [] as unknown[],
    selectedIndex: 0,
    lastCloseReason: null as "commit" | "cancel" | null,
  };
  let snapshot = {
    phase: state.phase,
    mode: "sticky" as const,
    releaseModifier: null,
    items: state.items,
    selectedIndex: 0,
    lastCloseReason: state.lastCloseReason,
  };
  const listeners = new Set<() => void>();
  const sync = () => {
    snapshot = {
      phase: state.phase,
      mode: "sticky",
      releaseModifier: null,
      items: state.items,
      selectedIndex: state.selectedIndex,
      lastCloseReason: state.lastCloseReason,
    };
    listeners.forEach((listener) => listener());
  };
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    openSticky: (input: { getItems: () => unknown[] }) => {
      state.phase = "visible";
      state.items = input.getItems();
      state.selectedIndex = 0;
      sync();
    },
    step: (delta: number) => {
      state.selectedIndex = Math.max(
        0,
        Math.min(state.items.length - 1, state.selectedIndex + delta),
      );
      sync();
    },
    selectIndex: (index: number) => {
      state.selectedIndex = index;
      sync();
    },
    commitSelected: () => {
      state.phase = "idle";
      state.lastCloseReason = "commit";
      sync();
      return true;
    },
    commitIndex: (index: number) => {
      state.selectedIndex = index;
      if (state.phase !== "visible") return false;
      state.phase = "idle";
      state.lastCloseReason = "commit";
      sync();
      return true;
    },
    cancel: () => {
      state.phase = "idle";
      state.lastCloseReason = "cancel";
      sync();
    },
  };
});

vi.mock("./runtime", () => ({
  workspaceSwitcherSession: switcherSession,
  getWorkspaceSwitcherSnapshot: () => switcherSession.getSnapshot(),
  subscribeWorkspaceSwitcher: (listener: () => void) => switcherSession.subscribe(listener),
}));
vi.mock("@/keyboard", () => ({
  useHardwareKeyboardPresent: () => false,
  useKeybindings: () => ({}),
  useOverlayRegistration: () => ({ ref: () => {}, actionScope: null }),
  createChordMatcher: () => ({ reset: () => {} }),
  getDisplayPlatform: () => "web",
}));
vi.mock("@/lib/overlay-root", () => ({
  OverlayLayerProvider: ({ children }: { children?: React.ReactNode }) => children,
  useGlobalOverlayLayer: () => 10,
}));
vi.mock("@/core-actions", () => ({ getWorkspaceSwitcherCycleKey: () => "Tab" }));
vi.mock("@/projects/icon-target", () => ({ createProjectIconTarget: () => null }));
vi.mock("@/utils/format-shortcut", () => ({ formatShortcut: () => "Tab" }));
vi.mock("@/utils/shortcut-platform", () => ({ getShortcutOs: () => "linux" }));
vi.mock("react-native", () => ({
  Platform: {
    OS: "web",
    select: (options: { web?: unknown; default?: unknown }) => options.web ?? options.default,
  },
  NativeModules: {},
  Dimensions: { get: () => ({ width: 1280, height: 800 }) },
  View: React.forwardRef(
    (
      {
        children,
        testID,
        ...props
      }: { children?: React.ReactNode; testID?: string; [key: string]: unknown },
      ref,
    ) => (
      <div
        ref={ref as React.Ref<HTMLDivElement>}
        {...Object.fromEntries(
          Object.entries(props).filter(([key]) => !key.startsWith("accessibility")),
        )}
        data-testid={testID}
      >
        {children}
      </div>
    ),
  ),
  Text: ({
    children,
    testID,
    numberOfLines: _numberOfLines,
    ...props
  }: {
    children?: React.ReactNode;
    testID?: string;
    numberOfLines?: number;
    [key: string]: unknown;
  }) => (
    <span
      {...Object.fromEntries(
        Object.entries(props).filter(([key]) => !key.startsWith("accessibility")),
      )}
      data-testid={testID}
    >
      {children}
    </span>
  ),
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => new Proxy({}, { get: () => ({}) }) },
  withUnistyles: (component: unknown) => component,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("expo-router", () => ({ router: { navigate: vi.fn() } }));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: { workspaceTitleSource: "title" } }),
}));
vi.mock("@/hooks/use-time-ago", () => ({ useCompactTimeAgo: () => null }));
vi.mock("@/plugins/client-state/connected-hosts", () => ({ connectedPluginHosts: [] }));
vi.mock("@/plugins/client-state/source", () => ({}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [],
  useHostMutations: () => ({}),
  getHostRuntimeStore: () => ({}),
}));
vi.mock("@/hosts/use-host-badges", () => ({ useHostBadges: () => new Map() }));
vi.mock("@/projects/icons", () => ({ useProjectIcons: () => new Map() }));
vi.mock("@/workspace-status", () => ({ useWorkspaceStatus: () => null }));
vi.mock("@/components/ui/modal", () => ({
  Modal: ({ children }: { children?: React.ReactNode }) => children,
}));
vi.mock("@/components/ui/press-highlight", () => ({
  PressHighlight: ({
    children,
    onPress,
    testID,
    accessibilityRole,
    accessibilityLabel,
    "aria-selected": ariaSelected,
  }: {
    children?: React.ReactNode;
    onPress?: () => void;
    testID?: string;
    accessibilityRole?: string;
    accessibilityLabel?: string;
    "aria-selected"?: boolean;
  }) => (
    <button
      type="button"
      data-testid={testID}
      role={accessibilityRole}
      aria-label={accessibilityLabel}
      aria-selected={ariaSelected}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));
vi.mock("@/components/status-icon", () => ({
  StatusIcon: ({ children }: { children?: React.ReactNode }) => children,
}));
vi.mock("@/components/project-icon-view", () => ({ ProjectIconView: () => null }));
vi.mock("@/hosts/host-badge", () => ({ HostBadge: () => null, HOST_BADGE_ICON_SIZE: 16 }));
vi.mock("@/git/pull-request-state-icon", () => ({ PullRequestStateIcon: () => null }));
vi.mock("@/components/icons/no-project-folder-icon", () => ({ NoProjectFolderIcon: () => null }));
vi.mock("lucide-react-native/icons/git-branch", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/git-pull-request", () => ({ default: () => null }));
import { WorkspaceSwitcherHud } from "./workspace-switcher-hud";
import { workspaceSwitcherSession } from "./runtime";
import type { SwitcherWorkspaceCandidate } from "./candidates";

function makeCandidate(id: string, title: string): SwitcherWorkspaceCandidate {
  return {
    serverId: "srv-local",
    workspaceId: id,
    workspaceKey: `srv-local:${id}`,
    name: title,
    title,
    project: { viewKey: "srv-local:proj-1", name: "Paseo", id: "proj-1", repoRoot: "/tmp/paseo" },
    currentBranch: `feat/${id}`,
    prHint: null,
    changeRequestNumber: null,
    activityAt: new Date("2026-12-06T00:00:00.000Z"),
    background: false,
    archivingAt: null,
  };
}

async function nextFrame(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("WorkspaceSwitcherHud focus and ARIA composite-widget behavior", () => {
  let opener: HTMLButtonElement;
  let queryClient: QueryClient;

  beforeEach(() => {
    opener = document.createElement("button");
    opener.textContent = "Opener";
    document.body.append(opener);
    opener.focus();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <WorkspaceSwitcherHud />
      </QueryClientProvider>,
    );
  });

  afterEach(() => {
    act(() => {
      workspaceSwitcherSession.cancel();
    });
    cleanup();
    queryClient.clear();
    opener.remove();
  });

  it("keeps DOM focus silently on the HUD container, marks rows tabIndex=-1, and tracks aria-activedescendant across steps", async () => {
    const candidates = [
      makeCandidate("ws-1", "Workspace One"),
      makeCandidate("ws-2", "Workspace Two"),
      makeCandidate("ws-3", "Workspace Three"),
    ];

    act(() => {
      workspaceSwitcherSession.openSticky({
        currentWorkspace: { serverId: "srv-local", workspaceId: "ws-1" },
        getItems: () => candidates,
      });
    });
    await nextFrame();
    await nextFrame();

    const hud = document.querySelector<HTMLElement>('[data-testid="workspace-switcher-hud"]');
    const row0 = document.querySelector<HTMLElement>(
      '[data-testid="workspace-switcher-row-srv-local:ws-1"]',
    );
    const row1 = document.querySelector<HTMLElement>(
      '[data-testid="workspace-switcher-row-srv-local:ws-1"]',
    );
    const row2 = document.querySelector<HTMLElement>(
      '[data-testid="workspace-switcher-row-srv-local:ws-3"]',
    );

    expect(hud?.getAttribute("data-testid")).toBe("workspace-switcher-hud");
    expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(3);
    expect(document.body.textContent).toContain("Workspace One");
    expect(document.body.textContent).toContain("Workspace Two");
    expect(document.body.textContent).toContain("Workspace Three");

    expect(hud?.getAttribute("tabindex")).toBe("-1");
    expect(row0?.getAttribute("role")).toBe("menuitem");
    expect(row1?.getAttribute("role")).toBe("menuitem");
    expect(row2?.getAttribute("role")).toBe("menuitem");

    const selectedInitially = document.querySelector<HTMLElement>('[aria-selected="true"]');
    expect(selectedInitially?.getAttribute("data-testid")).toBe(
      "workspace-switcher-row-srv-local:ws-1",
    );
    expect(selectedInitially?.getAttribute("data-testid")).toContain("workspace-switcher-row-");
    expect(hud?.getAttribute("aria-activedescendant")).toMatch(/row-/);

    act(() => {
      workspaceSwitcherSession.step(1);
    });
    await nextFrame();

    const selectedAfterStep = document.querySelector<HTMLElement>('[aria-selected="true"]');
    expect(selectedAfterStep?.getAttribute("data-testid")).toBe(
      "workspace-switcher-row-srv-local:ws-2",
    );
    expect(selectedAfterStep?.getAttribute("data-testid")).toContain("workspace-switcher-row-");
    expect(hud?.getAttribute("aria-activedescendant")).toMatch(/row-/);
    expect(row0?.getAttribute("aria-selected")).toBe("false");
  });

  it("shows a workspace with no project without a project icon or name", async () => {
    const scratch = { ...makeCandidate("ws-scratch", "Scratch notes"), project: null };
    act(() => {
      workspaceSwitcherSession.openSticky({
        currentWorkspace: { serverId: "srv-local", workspaceId: "ws-1" },
        getItems: () => [makeCandidate("ws-1", "Workspace One"), scratch],
      });
    });
    await nextFrame();
    await nextFrame();

    const row = document.querySelector<HTMLElement>(
      '[data-testid="workspace-switcher-row-srv-local:ws-scratch"]',
    );
    expect(
      row
        ?.querySelector('[data-testid="workspace-switcher-no-project-icon"]')
        ?.getAttribute("data-testid"),
    ).toBe("workspace-switcher-no-project-icon");
    expect(row?.textContent).not.toContain("Paseo");
    // The branch leads the meta line, with no separator before it.
    expect(row?.textContent).toContain("Scratch notesfeat/ws-scratch");
  });

  it("commits a selected workspace and removes the HUD, while cancel releases it without navigation", async () => {
    const candidates = [
      makeCandidate("ws-1", "Workspace One"),
      makeCandidate("ws-2", "Workspace Two"),
    ];
    act(() =>
      workspaceSwitcherSession.openSticky({ currentWorkspace: null, getItems: () => candidates }),
    );
    await nextFrame();
    const row = document.querySelector<HTMLElement>(
      '[data-testid="workspace-switcher-row-srv-local:ws-1"]',
    );
    if (!row) throw new Error("Expected a workspace switcher row");
    act(() => fireEvent.click(row));
    await nextFrame();
    expect(document.querySelector('[data-testid="workspace-switcher-hud"]')).toBeNull();
    expect(workspaceSwitcherSession.getSnapshot().lastCloseReason).toBe("commit");

    act(() =>
      workspaceSwitcherSession.openSticky({ currentWorkspace: null, getItems: () => candidates }),
    );
    await nextFrame();
    act(() => workspaceSwitcherSession.cancel());
    await nextFrame();
    expect(document.querySelector('[data-testid="workspace-switcher-hud"]')).toBeNull();
    expect(workspaceSwitcherSession.getSnapshot().lastCloseReason).toBe("cancel");
  });
});
