/**
 * @vitest-environment jsdom
 */
import React, { type ReactNode } from "react";
import { ActionRegistryProvider, createActionRegistry, createActionScopeStore } from "@/actions";
import { KeybindingRegistryProvider, createKeybindingRegistry } from "@/keyboard";
import { act, cleanup, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { create } from "zustand";
import { i18n } from "@/i18n/i18next";
import { usePaneContext, usePaneFocus } from "@/panels/pane-context";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import {
  useWorkspaceLayoutStore,
  collectAllPanes,
  type WorkspaceLayout,
} from "@/stores/workspace-layout-store";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { AdaptiveModalSheetProps } from "@/components/adaptive-modal-sheet";
import { useWorkspaceSetupStore } from "@/stores/workspace-setup-store";
import { newTabPanelRegistration } from "@/panels/new-tab-panel";
import { openUrlInWorkspaceTab } from "@/workspace-tabs/url-opener";
import type { WorkspaceTab } from "@/workspace-tabs/model";
import type { CenterChromeGeometry } from "@/shell-layout/types";
import type { WorkspaceDesktopTabsRowProps } from "./workspace-desktop-tabs-row";
import { workspaceRef } from "@/workspace/ref";
import { createWorkspaceScreenModel } from "@/workspace/screen-model/internal/model";

interface HostProps {
  children?: ReactNode;
  testID?: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  onPress?: () => void;
  onClick?: () => void;
  style?: unknown;
}

void i18n;
interface RouteSnapshot {
  workspace: WorkspaceDescriptor | null;
  connectionStatus: "online" | "offline" | "connecting";
}
const useRouteSnapshot = create<RouteSnapshot>(() => ({
  workspace: null,
  connectionStatus: "connecting",
}));

const fixtures = vi.hoisted(() => ({
  runProbeCycleNow: vi.fn(async () => undefined),
  splits: false,
  archiveFailed: false,

  clipboard: vi.fn<(text: string) => Promise<void>>(),
  fetchTimeline: vi.fn(async () => undefined),
  createBrowser: vi.fn(() => ({ browserId: "web-preview" })),
  navigate: vi.fn(),
  preferred: vi.fn(),
  beside: vi.fn(),
  preview: vi.fn(),
  openExplorer: vi.fn(),
  pullRequest: vi.fn(),
  revealFile: vi.fn(async () => true),
  closeTabs: vi.fn(async () => true),
  closePane: vi.fn(async () => true),

  router: {
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    canGoBack: vi.fn(() => false),
  },
  storeCalls: {
    closeTab: vi.fn(),
    revealWorkspaceTab: vi.fn(),
    selectTabInPane: vi.fn(),
    setFocusedAgentId: vi.fn(),
    setFocusedTerminalId: vi.fn(),
    openTab: vi.fn(),
  },
}));

const stableClient = {
  createTerminal: vi.fn<DaemonClient["createTerminal"]>(),
  listTerminals: vi.fn<DaemonClient["listTerminals"]>(),
  updateAgent: vi.fn<(id: string, patch: { name: string }) => Promise<void>>(),
  refreshAgent: vi.fn<(id: string) => Promise<{ historyDiverged: boolean }>>(),
  restoreWorkspace: vi.fn<DaemonClient["restoreWorkspace"]>(),
  inspectWorkspaceRecovery: vi.fn<DaemonClient["inspectWorkspaceRecovery"]>(),
};
const stableToast = {
  error: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
  copied: vi.fn(),
  show: vi.fn(),
};
const stableEmptyAgentIds: string[] = [];
let queryClient: QueryClient;
const stableSessionState = {
  sessions: {
    "host-a": {
      hasRestoredCachedDirectory: true,
      agents: new Map<
        string,
        { title: string; provider: string; runtimeInfo: { sessionId: string } }
      >(),
      agentTimelineCursor: new Map<string, { epoch: string; endSeq: number }>(),
      workspaces: new Map(),
      agentDetails: new Map(),
      hasHydratedAgents: true,
      hasHydratedWorkspaces: true,
      serverInfo: { features: { providersSnapshot: false, workspaceRecovery: true } },
      client: stableClient,
      viewedTimelineSync: null,
    },
  },
  agentLastActivity: new Map(),
  setFocusedAgentId: fixtures.storeCalls.setFocusedAgentId,
  setFocusedTerminalId: fixtures.storeCalls.setFocusedTerminalId,
  setQueuedMessages: vi.fn(),
};

interface PassthroughProps extends Omit<HostProps, "children"> {
  children?: ReactNode | ((value: unknown) => ReactNode);
}

function passthrough({ children, testID }: PassthroughProps) {
  const renderedChildren = typeof children === "function" ? children(null) : children;
  return <div data-testid={testID}>{renderedChildren}</div>;
}

vi.mock("lucide-react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("lucide-react-native")>();
  const MissingIcon: React.ComponentType<{ size?: number; uniProps?: unknown }> = () => null;
  return { ...actual, Camera: actual.Camera ?? MissingIcon };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("expo-router/react-navigation", () => ({ useIsFocused: () => true }));
vi.mock("expo-router", () => ({
  useRouter: () => fixtures.router,
  usePathname: () => "/h/host-a/workspace-a",
}));
vi.mock("@/hooks/use-daemon-config", () => ({ useDaemonConfig: () => ({ config: null }) }));
vi.mock("@/archived-workspaces", () => ({
  useArchivedWorkspace: () => ({ workspace: null, pending: false, failed: fixtures.archiveFailed }),
}));
vi.mock("@/archived-agents", () => ({
  useArchivedAgentsMenu: () => ({ trigger: null, pages: [] }),
  useArchivedAgentsLauncher: () => ({ agents: [], hasMore: false }),
}));
vi.mock("@/workspace/use-workspace-archive-action", () => ({
  useWorkspaceArchiveAction: () => ({ canArchive: false, archive: vi.fn() }),
}));
vi.mock("@/utils/clipboard", () => ({ copyToClipboard: fixtures.clipboard }));
vi.mock("@/file-explorer/workspace-tree", () => ({
  revealWorkspaceExplorerEntry: fixtures.revealFile,
  openWorkspaceExplorerDirectory: vi.fn(),
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  navigateToWorkspace: fixtures.navigate,
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({ visible, children, header, testID }: AdaptiveModalSheetProps) =>
    visible ? (
      <div role="dialog" aria-label={header?.title} data-testid={testID}>
        {children}
      </div>
    ) : null,
}));
vi.mock("zustand/traditional", () => ({
  useStoreWithEqualityFn: (
    store: (selector: (state: typeof stableSessionState) => unknown) => unknown,
    selector: (state: typeof stableSessionState) => unknown,
  ) => store(selector),
}));

vi.mock("@/assistant-file-links", () => ({
  AssistantFileLinkResolverProvider: passthrough,
  createInlinePathOpener: () => ({ open: vi.fn(async () => undefined), cancel: vi.fn() }),
}));
vi.mock("@/hooks/use-file-explorer-actions", () => ({
  useFileExplorerActions: () => ({ revealDirectory: vi.fn() }),
}));
vi.mock("@/workspace-tabs/navigation", () => ({
  revealWorkspaceTab: fixtures.storeCalls.revealWorkspaceTab,
}));
vi.mock("@/screens/workspace/explorer-sidebar", () => ({ ExplorerSidebarDock: passthrough }));
vi.mock("@/screens/workspace/explorer-sidebar/frame", () => ({ ExplorerFrame: passthrough }));
vi.mock("@/components/workspace-tab-drag-scope", () => ({ WorkspaceTabDragScope: passthrough }));
vi.mock("@/shell-layout/provider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/shell-layout/provider")>();
  const chrome: CenterChromeGeometry = {
    width: 1024,
    headerVariant: "full",
    headerHeight: 88,
    showsTabRail: true,
    tabRailWidth: 1024,
    floatingHeader: false,
    actionsPlacement: "header",
  };
  return { ...actual, useCenterChromeLayout: () => chrome };
});
vi.mock("@/composer/editing-session", () => ({
  ComposerEditingScope: passthrough,
  WorkspaceComposerEditingSessionsProvider: passthrough,
  useComposerTabFullscreen: () => false,
}));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: passthrough,
  TooltipContent: () => null,
  TooltipTrigger: passthrough,
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: ({ accessibilityLabel }: HostProps) => (
    <span role="progressbar" aria-label={accessibilityLabel} data-testid="loading-spinner" />
  ),
}));
vi.mock("@/components/ui/isolated-bottom-sheet-modal", () => ({
  SheetHostScope: passthrough,
  IsolatedBottomSheetModal: passthrough,
}));
vi.mock("@/components/details-sheet", () => ({ DetailsSheet: passthrough }));
vi.mock("@/components/ui/pane-content-toolbar", () => ({
  ToolbarButton: ({ children, testID, accessibilityLabel, onPress }: HostProps) => (
    <button type="button" data-testid={testID} aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/hosts/host-refusal-sheet", () => ({ HostRefusalHeaderButton: () => null }));
vi.mock("@/components/headers/sidebar-menu-toggle", () => ({ SidebarMenuToggle: passthrough }));
vi.mock("@/components/headers/screen-header", () => ({
  ScreenHeader: ({ left, right }: { left?: ReactNode; right?: ReactNode }) => (
    <div data-testid="screen-header">
      {left}
      {right}
    </div>
  ),
}));
vi.mock("@/notes/notes-header-button", () => ({ NotesHeaderButton: passthrough }));
vi.mock("@/components/headers/menu-header", () => ({ MenuHeader: passthrough }));
vi.mock("@/components/headers/screen-title", () => ({
  ScreenTitle: ({ children, testID }: HostProps) => <h1 data-testid={testID}>{children}</h1>,
}));
vi.mock("@gorhom/portal", () => ({ PortalHost: () => null, Portal: passthrough }));
vi.mock("@/components/ui/edge-fade", () => ({ EdgeFade: () => null }));
vi.mock("@/agent-stream/top-overlay", () => ({
  StreamTopOverlayProvider: passthrough,
  supportsStreamTopOverlay: false,
}));
vi.mock("@/screens/workspace/compact-workspace-header", () => ({
  CompactWorkspaceHeader: () => null,
  MobileWorkspaceTabSwitcher: passthrough,
}));
vi.mock("@/screens/workspace/workspace-header-project-row", () => ({
  WorkspaceHeaderProjectRow: passthrough,
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => false }));
vi.mock("@/components/ui/floating-panel-portal", () => ({
  FloatingPanelPortalHost: passthrough,
  FloatingPanelPortalHostNameProvider: passthrough,
}));
vi.mock("@/components/split-drop-zone", () => ({ SplitDropZone: () => null }));
vi.mock("@/components/resize-handle", () => ({ ResizeHandle: () => null }));
vi.mock("@/components/desktop/titlebar-drag-surface", () => ({ TitlebarDragSurface: passthrough }));
vi.mock("@/git/workspace-actions", () => ({ WorkspaceActions: passthrough }));
vi.mock("@/workspace/open-in-editor/button", () => ({ WorkspaceOpenInEditorButton: passthrough }));
vi.mock("@/screens/workspace/scripts", () => ({
  WorkspaceScriptsButton: passthrough,
  useWorkspaceScriptActions: () => ({
    handleScriptTerminalStarted: vi.fn(),
    handleViewTerminal: vi.fn(),
    handleOpenUrl: vi.fn(),
  }),
}));
vi.mock("@/screens/workspace/workspace-new-tab-menu", () => ({
  WorkspaceNewTabMenuContent: () => null,
}));
vi.mock("@/screens/workspace/workspace-explorer-toggle", () => ({
  WorkspaceArchifyButton: passthrough,
  WorkspaceExplorerSidebarToggle: passthrough,
  WorkspaceHeaderExplorerToggle: passthrough,
  EXPLORER_TOGGLE_KEYS: [],
  resolveWorkspaceExplorerToggleOwner: () => "header",
  useWorkspaceExplorerControls: ({
    expanded,
    onToggle,
  }: {
    expanded: boolean;
    onToggle: () => void;
  }) => ({
    inDesktopTitlebar: false,
    headerAction: null,
    explorerAction: null,
    tabSwitcher: null,
    toggleProps: { expanded, onToggle },
  }),
}));
vi.mock("@/components/import-session-sheet", () => ({
  ImportSessionSheet: ({
    visible,
    cwd,
    onClose,
    onImportedAgent,
  }: React.ComponentProps<
    typeof import("@/components/import-session-sheet").ImportSessionSheet
  >) => {
    const finish = React.useCallback(() => {
      onClose();
      onImportedAgent?.("imported");
    }, [onClose, onImportedAgent]);
    return visible ? (
      <div role="dialog" aria-label="Import session">
        {cwd}
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" onClick={finish}>
          Import selected
        </button>
      </div>
    ) : null;
  },
}));
vi.mock("@/hooks/use-import-session", () => ({ useNavigateToImportedAgent: () => vi.fn() }));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => stableToast }));
vi.mock("@/utils/client-id", () => ({ getOrCreateClientId: vi.fn(async () => "client-a") }));
vi.mock("@/stores/panel-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/stores/panel-store")>();
  return {
    ...actual,
    DEFAULT_SIDEBAR_WIDTH: 280,
    selectIsAgentListOpen: () => false,
    usePanelStore: (selector: (state: Record<string, unknown>) => unknown) =>
      selector({
        desktop: { focusModeEnabled: false },
        toggleFocusMode: vi.fn(),
        showMobileAgent: vi.fn(),
      }),
  };
});
vi.mock("@/utils/desktop-sidebar-toggle", () => ({
  toggleDesktopSidebarsWithCheckoutIntent: vi.fn(),
}));
vi.mock("@/workspace-tabs/explorer-sidebar", () => ({
  isExplorerSidebarOpen: () => false,
  openExplorerSidebarView: fixtures.openExplorer,
  toggleExplorerSidebar: vi.fn(),
  useIsExplorerSidebarOpen: () => false,
}));
vi.mock("@/workspace-tabs/open-beside", () => ({
  openPreferredWorkspacePreview: fixtures.preview,
  openPreferredWorkspaceTarget: fixtures.preferred,
  openWorkspaceTargetBeside: fixtures.beside,
}));
vi.mock("@/workspace-tabs/open-supporting-view", () => ({
  openWorkspacePullRequest: fixtures.pullRequest,
}));
vi.mock("@/performance/native-trace", () => ({ traceInstant: vi.fn() }));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: Object.assign(
    (selector: (state: typeof stableSessionState) => unknown) => selector(stableSessionState),
    { getState: () => stableSessionState },
  ),
}));
vi.mock("@/stores/workspace-layout-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/stores/workspace-layout-store")>();
  const store = actual.createWorkspaceLayoutStore(undefined, {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  });
  return {
    ...actual,
    useWorkspaceLayoutStore: store,
    usePendingWorkspaceOpen: () => null,
    useWorkspaceLayoutStoreHydrated: () => true,
  };
});
vi.mock("@/panels/register-panels", () => ({ ensurePanelsRegistered: () => undefined }));
vi.mock("@/hooks/use-settings", () => ({
  useSettings: (selector: (settings: Record<string, unknown>) => unknown) =>
    selector({ openInSidePane: false, pullRequestOpenLocation: "main" }),
}));
vi.mock("@/hooks/use-keyboard-action-handler", () => ({
  useKeyboardActionHandler: () => undefined,
}));
vi.mock("@/keyboard/handler-id", () => ({ buildWorkspaceKeyboardHandlerId: () => "workspace" }));
vi.mock("@/stores/create-flow-store", () => {
  const state = { pendingByDraftId: new Map() };
  const useCreateFlowStore = Object.assign(
    (selector: (value: typeof state) => unknown) => selector(state),
    { getState: () => state },
  );
  return { useCreateFlowStore };
});
vi.mock("./visible-agent-ids", () => ({ useVisibleAgentIds: () => stableEmptyAgentIds }));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    runProbeCycleNow: fixtures.runProbeCycleNow,
    fetchAgentTimeline: fixtures.fetchTimeline,
    prepareWorkspaceRoute: vi.fn(async () => undefined),
    acquireScriptStatusDemand: () => vi.fn(),
    prepareAgentTimeline: vi.fn(async () => undefined),
  }),
  useHostRuntimeClient: () => stableClient,
  useHostRuntimeIsConnected: () => useRouteSnapshot((state) => state.connectionStatus === "online"),
  useHostRuntimeSnapshot: () => {
    const connectionStatus = useRouteSnapshot((state) => state.connectionStatus);
    return {
      connectionStatus,
      lastError: connectionStatus === "offline" ? "transport closed" : null,
    };
  },
  useHosts: () => [{ serverId: "host-a", label: "Build host", connections: [] }],
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({ prefetchProvidersSnapshot: vi.fn() }));
vi.mock("@/stores/session-store-hooks", () => ({
  useWorkspace: () => useRouteSnapshot((state) => state.workspace),
}));
vi.mock("@/terminal/hooks/use-workspace-terminal-session-retention", () => ({
  useWorkspaceTerminalSessionRetention: () => undefined,
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: vi.fn(async () => true) }));
vi.mock("@/hooks/use-archive-agent", () => ({
  useArchiveAgent: () => ({ archiveAgent: vi.fn(async () => undefined) }),
}));
vi.mock("@/hooks/use-stable-event", () => ({ useStableEvent: <T,>(callback: T) => callback }));
vi.mock("@/desktop/browser/resident-webviews", () => ({ removeResidentBrowserWebview: vi.fn() }));
vi.mock("@/desktop/browser/store", () => ({
  createWorkspaceBrowser: fixtures.createBrowser,
  useBrowserStore: { getState: () => ({ removeBrowser: vi.fn() }) },
}));
vi.mock("@/desktop/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/desktop/host")>();
  return { ...actual, isElectronRuntime: () => false, getDesktopHost: () => null };
});

vi.mock("@/stores/draft-store", () => ({
  useDraftStore: {
    getState: () => ({
      collectActiveAttachmentIds: () => new Set(),
      clearDraftInput: vi.fn(),
      clearDraftMetadata: vi.fn(),
    }),
  },
}));
vi.mock("@/stores/draft-keys", () => ({ generateDraftId: () => "draft-a" }));
vi.mock("@/utils/workspace-identity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/workspace-identity")>();
  return {
    ...actual,
    resolveWorkspaceRouteId: ({ routeWorkspaceId }: { routeWorkspaceId: string }) =>
      routeWorkspaceId,
    normalizeWorkspaceOpaqueId: (value: string) => value.trim(),
  };
});
vi.mock("@/subagents/use-open-agent-tab-labels", () => ({
  useOpenAgentTabLabels: () => undefined,
}));
vi.mock("@/screens/workspace/workspace-tab-presentation", () => {
  const presentation = { label: "Agent Alpha", titleState: "ready" as const };
  return {
    WorkspaceTabPresentationResolver: ({
      children,
    }: {
      children: (value: typeof presentation) => ReactNode;
    }) => children(presentation),
  };
});
vi.mock("@/screens/workspace/workspace-desktop-tabs-row", () => ({
  WorkspaceTabMeasurementScope: ({ children }: { children?: React.ReactNode }) => children,
  useWorkspaceNewTabKeyboardAction: () => undefined,
  WorkspaceDesktopTabsRow: ({
    tabs,
    onNavigateTab,
    onCloseTab,
    onSplitRight,
    onSplitDown,
    onCreateNewTab,
    paneId,
  }: WorkspaceDesktopTabsRowProps) => {
    const add = React.useCallback(() => onCreateNewTab({ paneId }), [onCreateNewTab, paneId]);
    const firstTab = tabs[0]?.tab ?? null;
    const handleNavigateTab = React.useCallback(
      (event: React.MouseEvent<HTMLButtonElement>) => {
        const tabId = event.currentTarget.dataset.tabId;
        if (tabId) onNavigateTab(tabId);
      },
      [onNavigateTab],
    );
    const handleCloseTab = React.useCallback(() => {
      if (firstTab) void onCloseTab(firstTab.tabId);
    }, [firstTab, onCloseTab]);
    return (
      <div data-testid="desktop-tabs-row">
        {onSplitRight ? (
          <button type="button" onClick={onSplitRight}>
            Split right
          </button>
        ) : null}
        {onSplitDown ? (
          <button type="button" onClick={onSplitDown}>
            Split down
          </button>
        ) : null}
        <button type="button" onClick={add}>
          New tab
        </button>
        {tabs.map(({ tab, isActive }) => (
          <button
            key={tab.tabId}
            type="button"
            data-tab-id={tab.tabId}
            aria-pressed={isActive}
            onClick={handleNavigateTab}
          >
            {tab.tabId}
          </button>
        ))}
        {firstTab ? (
          <button
            type="button"
            data-testid="close-tab"
            aria-label={`Close ${firstTab.tabId}`}
            onClick={handleCloseTab}
          >
            close
          </button>
        ) : null}
      </div>
    );
  },
}));
vi.mock("@/desktop/browser/new-tab-requests", () => ({
  useDesktopBrowserNewTabRequests: () => undefined,
}));
// Render the real desktop menu items. The native popover is the only part
// replaced: a disclosure keeps the same trigger, disabled state and callbacks.
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: HostProps) => <details>{children}</details>,
  DropdownMenuTrigger: ({ accessibilityLabel, testID, children }: HostProps) => (
    <summary aria-label={accessibilityLabel} data-testid={testID}>
      {children}
    </summary>
  ),
  DropdownMenuContent: ({ children, testID }: HostProps) => (
    <div role="menu" data-testid={testID}>
      {children}
    </div>
  ),
  DropdownMenuSeparator: () => null,
  DropdownMenuLabel: passthrough,
  DropdownMenuItem: ({
    children,
    onSelect,
    disabled,
    testID,
  }: HostProps & { onSelect?: () => void }) => (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      data-testid={testID}
      onClick={onSelect}
    >
      {children}
    </button>
  ),
}));
vi.mock("@/plugins", () => ({ PluginHeaderButtons: passthrough }));
vi.mock("@/plugins/registry", () => ({ useInstalledPlugins: () => [] }));
vi.mock("@/components/terminal-profile-icon", () => ({ TerminalProfileIcon: () => null }));
vi.mock("@/utils/desktop-window", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/desktop-window")>()),
  useHasWindowChromeObstruction: () => false,
  WindowChromeRegion: passthrough,
  WindowChromeSafeArea: passthrough,
}));
vi.mock("@/workspace-tabs/agent-visibility", () => ({
  buildWorkspaceTabSnapshot: vi.fn(),
  createWorkspaceAgentVisibilitySelector: () => () => ({
    activeAgentIds: new Set<string>(),
    autoOpenAgentIds: new Set<string>(),
    foreignAgentIds: new Set<string>(),
  }),
  workspaceAgentVisibilityEqual: () => true,
}));
// Leave WorkspacePaneContent and its focus providers mounted. Only the agent's
// own conversation UI is outside this screen test.
vi.mock("@/panels/panel-registry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/panels/panel-registry")>();
  function AgentPanel() {
    const {
      tabId,
      target,
      workspace: paneWorkspace,
      openFileInWorkspace,
      openTab,
      openAgentTab,
      openImportSheet,
    } = usePaneContext();
    const { isInteractive } = usePaneFocus();
    const openFile = React.useCallback(
      (event: React.MouseEvent<HTMLButtonElement>) => {
        const disposition = event.currentTarget.value;
        if (disposition !== "main" && disposition !== "side" && disposition !== "preferred")
          throw new Error("Invalid disposition");
        openFileInWorkspace({
          location: { path: "  src\\model.ts  ", lineStart: 14, lineEnd: 18 },
          disposition,
        });
      },
      [openFileInWorkspace],
    );
    const openDiff = React.useCallback(() => openTab({ kind: "working_diff" }), [openTab]);
    const openChild = React.useCallback(() => openAgentTab?.("child"), [openAgentTab]);
    if (target.kind !== "agent")
      return (
        <div data-testid={`content-${target.kind}`}>
          {target.kind === "file" ? target.path : target.kind}
        </div>
      );
    return (
      <>
        <section
          data-testid={`pane-${tabId}`}
          aria-label={target.agentId}
          aria-disabled={!isInteractive}
        >
          {paneWorkspace.workspaceId}
        </section>
        <button type="button" value="main" onClick={openFile}>
          Open file
        </button>
        <button type="button" value="side" onClick={openFile}>
          Open beside
        </button>
        <button type="button" value="preferred" onClick={openFile}>
          Open preferred
        </button>
        <button type="button" onClick={openDiff}>
          View diff
        </button>
        <button type="button" onClick={openChild}>
          View child
        </button>
        <button type="button" onClick={openImportSheet}>
          Import here
        </button>
      </>
    );
  }
  return {
    ...actual,
    getPanelRegistration: (kind: string) =>
      kind === "new_tab"
        ? newTabPanelRegistration
        : { component: AgentPanel, presentation: { label: () => kind, icon: () => null } },
  };
});
vi.mock("@/screens/workspace/sheet-tabs", () => ({ SheetTabs: passthrough }));
vi.mock("@/workspace/focus", () => ({ WorkspaceFocusProvider: passthrough }));
vi.mock("@/git/diff-document/workspace-cache", () => ({
  DiffDocumentWorkspaceCacheProvider: passthrough,
}));

vi.mock("@/screens/workspace/workspace-bulk-close", () => ({
  buildBulkCloseConfirmationMessage: () => "close",
  classifyBulkClosableTabs: () => [],
  closeBulkWorkspaceTabs: vi.fn(),
}));
vi.mock("@/subagents", () => ({
  resolveCloseAgentTabPolicy: () => ({ kind: "archive-on-close" }),
}));
vi.mock("@/panels/panel-instance-attributes", () => ({
  getPanelInstanceAttributes: () => ({ modified: false }),
  useModifiedPanelTabIds: () => [],
}));

vi.mock("@/constants/layout", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/constants/layout")>();
  return {
    ...actual,
    getIsElectronRuntimeMac: () => false,
    supportsDesktopPaneSplits: () => fixtures.splits,
    useIsCompactFormFactor: () => false,
  };
});
vi.mock("@/constants/platform", () => ({
  getIsElectron: () => false,
  isNative: false,
  isWeb: true,
}));
vi.mock("@/utils/terminal-default-colors", () => ({
  getActiveTerminalDefaultColors: () => ({ foreground: "#eee", background: "#222" }),
}));
vi.mock("@/screens/workspace/use-workspace-checkout-status", () => ({
  useWorkspaceCheckoutStatus: () => ({
    checkoutQuery: { data: { isGit: true, currentBranch: "main" }, isError: false },
    isCheckoutStatusLoading: false,
  }),
}));
vi.mock("@/git/use-status-query", () => ({}));
vi.mock("@/panels/pull-request", () => ({ useWorkspacePullRequestDiscovery: () => false }));
vi.mock("@/screenshot/pending-capture", () => ({ setPendingScreenshot: vi.fn() }));
vi.mock("@/screenshot/provider", () => ({ useScreenshotCapture: () => null }));
import { WorkspaceScreen } from "./workspace-screen";

const actionScopes = createActionScopeStore();
const actionRegistry = createActionRegistry({ scopes: actionScopes });
const keybindingRegistry = createKeybindingRegistry({
  actions: actionRegistry,
  scopes: actionScopes,
});

function WorkspaceActionProviders({ children }: { children?: React.ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <ActionRegistryProvider actions={actionRegistry} scopes={actionScopes}>
        <KeybindingRegistryProvider keybindings={keybindingRegistry}>
          {children}
        </KeybindingRegistryProvider>
      </ActionRegistryProvider>
    </QueryClientProvider>
  );
}

function renderWorkspaceScreen(ui: React.ReactElement) {
  return render(ui, { wrapper: WorkspaceActionProviders });
}

const workspaceDescriptor: WorkspaceDescriptor = {
  createdAt: null,
  lastUserMessageAt: null,
  id: "workspace-a",
  projectId: "project-a",
  projectDisplayName: "Project A",
  projectRootPath: "/repo/project-a",
  workspaceDirectory: "/repo/project-a",
  projectKind: "git",
  workspaceKind: "local_checkout",
  name: "Workspace A",
  status: "running",
  diffStat: null,
  scripts: [],
  archivingAt: null,
  statusEnteredAt: null,
};
function setReadyWorkspaceFixtures() {
  const tabs: WorkspaceTab[] = [
    { tabId: "agent-a", target: { kind: "agent", agentId: "alpha" }, createdAt: 1 },
    { tabId: "agent-b", target: { kind: "agent", agentId: "beta" }, createdAt: 2 },
  ];
  const pane = { id: "main", tabs, tabIds: tabs.map((tab) => tab.tabId), focusedTabId: "agent-a" };
  const layout: WorkspaceLayout = { focusedPaneId: pane.id, root: { kind: "pane", pane } };
  useWorkspaceLayoutStore.setState({ layoutByWorkspace: { "host-a:workspace-a": layout } });
  useRouteSnapshot.setState({ workspace: workspaceDescriptor, connectionStatus: "online" });
}

const workspace = workspaceRef("host-a", "workspace-a");
const workspaceModel = createWorkspaceScreenModel(workspace, {
  layout: useWorkspaceLayoutStore,
  revealTab: (workspaceKey, tabId) => {
    fixtures.storeCalls.revealWorkspaceTab(workspaceKey, tabId);
    return tabId;
  },
  tabs: {
    closeTab: async (workspaceKey, tabId) => {
      fixtures.storeCalls.closeTab(workspaceKey, tabId);
      return true;
    },
    closeTabs: fixtures.closeTabs,
    closePane: fixtures.closePane,
    reopenClosedTab: () => true,
  },
  onUserAction: () => undefined,
  scheduleNextFrame: (callback) => {
    const handle = requestAnimationFrame(callback);
    return () => cancelAnimationFrame(handle);
  },
});

function dispatch(suffix: string, index?: number) {
  act(() => {
    expect(actionRegistry.dispatch(`paseo/workspace.${suffix}`, { index })).toBe(true);
  });
}

describe("WorkspaceScreen lane AD", () => {
  beforeEach(() => {
    useRouteSnapshot.setState(useRouteSnapshot.getInitialState());
    fixtures.splits = false;
    fixtures.archiveFailed = false;
    useWorkspaceSetupStore.getState().clearServer(workspace.serverId);
    stableClient.listTerminals.mockResolvedValue({
      requestId: "list",
      terminals: [],
      cwd: workspaceDescriptor.workspaceDirectory,
    });
    stableClient.createTerminal.mockReset().mockResolvedValue({
      requestId: "create",
      terminal: {
        id: "term-a",
        name: "Shell",
        cwd: workspaceDescriptor.workspaceDirectory,
        workspaceId: workspace.workspaceId,
      },
      error: null,
    });
    fixtures.clipboard.mockResolvedValue(undefined);
    stableSessionState.sessions["host-a"].agents.clear();
    stableSessionState.sessions["host-a"].agentTimelineCursor.clear();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
    });
    useWorkspaceLayoutStore.setState(
      { ...useWorkspaceLayoutStore.getInitialState(), reconcileTabs: vi.fn() },
      true,
    );
    fixtures.router.push.mockReset();
    fixtures.router.replace.mockReset();
    fixtures.router.back.mockReset();
    fixtures.router.canGoBack.mockReturnValue(false);
    fixtures.storeCalls.revealWorkspaceTab.mockReset();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    queryClient.clear();
    vi.restoreAllMocks();
  });

  it("replaces the connection spinner with the workspace title and focused agent pane", () => {
    const view = renderWorkspaceScreen(
      <WorkspaceScreen workspace={workspace} model={workspaceModel} isFocused />,
    );
    expect(
      screen.getByRole("progressbar", { name: "Connecting" }).getAttribute("data-testid"),
    ).toBe("loading-spinner");
    expect(screen.queryByTestId("workspace-header-title")).toBeNull();
    expect(screen.queryByTestId("pane-agent-a")).toBeNull();
    act(setReadyWorkspaceFixtures);
    expect(screen.queryByTestId("workspace-loading")).toBeNull();
    expect(screen.queryByTestId("loading-spinner")).toBeNull();
    expect(screen.getByTestId("workspace-header-title").textContent).toBe("Workspace A");
    const pane = screen.getByRole("region", { name: "alpha" });
    expect(pane.textContent).toBe("workspace-a");
    expect(pane.getAttribute("aria-disabled")).toBe("false");
    view.rerender(
      <WorkspaceScreen workspace={workspace} model={workspaceModel} isFocused={false} />,
    );
    expect(pane.getAttribute("aria-disabled")).toBe("true");
    view.rerender(<WorkspaceScreen workspace={workspace} model={workspaceModel} isFocused />);
    expect(screen.getByTestId("pane-agent-a")).toBe(pane);
    expect(pane.getAttribute("aria-disabled")).toBe("false");
  });

  it("explains an offline host, opens its settings, then retries and recovers in place", () => {
    useRouteSnapshot.setState({ connectionStatus: "offline" });
    renderWorkspaceScreen(
      <WorkspaceScreen workspace={workspace} model={workspaceModel} isFocused />,
    );
    expect(screen.queryByTestId("pane-agent-a")).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getByText("Build host is offline").textContent).toBe("Build host is offline");
    expect(screen.getByText("Host status: Offline").textContent).toBe("Host status: Offline");
    expect(screen.getByText("transport closed").textContent).toBe("transport closed");
    fireEvent.click(screen.getByRole("button", { name: "Manage host" }));
    expect(fixtures.router.push).toHaveBeenCalledExactlyOnceWith("/settings/hosts/host-a");
    expect(fixtures.runProbeCycleNow).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(fixtures.runProbeCycleNow).toHaveBeenCalledExactlyOnceWith("host-a", {
      clearRefusals: true,
    });
    act(() => useRouteSnapshot.setState({ connectionStatus: "connecting" }));
    expect(screen.getByRole("progressbar").getAttribute("aria-label")).toBe("Connecting");
    expect(screen.queryByText("transport closed")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    act(setReadyWorkspaceFixtures);
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByText("Build host is offline")).toBeNull();
    expect(screen.queryByRole("button", { name: "Manage host" })).toBeNull();
    expect(screen.getByTestId("workspace-header-title").textContent).toBe("Workspace A");
    expect(screen.getByTestId("pane-agent-a").getAttribute("aria-disabled")).toBe("false");
  });

  it("routes desktop tab selection and close clicks to the correct workspace host ports", async () => {
    setReadyWorkspaceFixtures();
    renderWorkspaceScreen(
      <WorkspaceScreen workspace={workspace} model={workspaceModel} isFocused />,
    );
    const rail = within(screen.getByTestId("desktop-tabs-row"));
    expect(rail.getByRole("button", { name: "agent-a" }).getAttribute("aria-pressed")).toBe("true");
    expect(fixtures.storeCalls.revealWorkspaceTab).not.toHaveBeenCalled();
    fireEvent.click(rail.getByRole("button", { name: "agent-b", pressed: false }));
    expect(fixtures.storeCalls.revealWorkspaceTab).toHaveBeenCalledExactlyOnceWith(
      "host-a:workspace-a",
      "agent-b",
    );
    expect(fixtures.storeCalls.closeTab).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(rail.getByRole("button", { name: "Close agent-a" }));
    });
    expect(fixtures.storeCalls.closeTab).toHaveBeenCalledExactlyOnceWith(
      "host-a:workspace-a",
      "agent-a",
    );
    expect(fixtures.storeCalls.revealWorkspaceTab).toHaveBeenCalledTimes(1);
  });
  it("splits a live workspace, replaces the new-tab pane from its launcher and moves the active agent between panes", () => {
    fixtures.splits = true;
    setReadyWorkspaceFixtures();
    const split = vi.spyOn(useWorkspaceLayoutStore.getState(), "splitPaneEmpty");
    const move = vi.spyOn(useWorkspaceLayoutStore.getState(), "moveTabToPane");
    const replaceTab = vi.spyOn(useWorkspaceLayoutStore.getState(), "replaceTab");
    renderWorkspaceScreen(
      <WorkspaceScreen workspace={workspace} model={workspaceModel} isFocused />,
    );
    const main = screen.getByTestId("workspace-pane-main");
    fireEvent.click(within(main).getByRole("button", { name: "Split right" }));
    expect(split).toHaveBeenCalledExactlyOnceWith(workspace.key, {
      targetPaneId: "main",
      position: "right",
    });
    const panes = () =>
      collectAllPanes(useWorkspaceLayoutStore.getState().layoutByWorkspace[workspace.key].root);
    expect(panes()).toHaveLength(2);
    const right = panes()[1];
    const panel = screen.getByTestId(`workspace-pane-${right.id}`);
    expect(screen.getByTestId("pane-agent-a").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(within(panel).getByTestId("workspace-new-tab-browser"));
    expect(replaceTab).toHaveBeenCalledExactlyOnceWith(
      workspace.key,
      right.focusedTabId,
      { kind: "browser", browserId: "web-preview" },
      undefined,
    );
    expect(within(panel).getByTestId("content-browser").textContent).toBe("browser");
    dispatch("pane.focus.left");
    expect(screen.getByTestId("pane-agent-a").getAttribute("aria-disabled")).toBe("false");
    dispatch("pane.move-tab.right");
    expect(move).toHaveBeenCalledExactlyOnceWith(workspace.key, "agent-a", right.id);
    expect(within(panel).getByRole("region", { name: "alpha" }).textContent).toBe("workspace-a");
    expect(within(main).getByRole("region", { name: "beta" }).textContent).toBe("workspace-a");
    dispatch("pane.split.down");
    expect(split).toHaveBeenLastCalledWith(workspace.key, {
      targetPaneId: right.id,
      position: "bottom",
    });
    expect(panes()).toHaveLength(3);
    dispatch("pane.close");
    expect(fixtures.closePane).toHaveBeenCalledExactlyOnceWith(workspace.key, panes()[2].id);
  });
  it("uses the focused tab for cycling and bulk close, then relinquishes action ownership on blur", () => {
    setReadyWorkspaceFixtures();
    const view = renderWorkspaceScreen(
      <WorkspaceScreen workspace={workspace} model={workspaceModel} isFocused />,
    );
    dispatch("tab.previous");
    dispatch("tab.next");
    dispatch("tab.navigate.index", 1);
    dispatch("tab.navigate.index", 4);
    expect(fixtures.storeCalls.revealWorkspaceTab.mock.calls).toEqual([
      [workspace.key, "agent-b"],
      [workspace.key, "agent-b"],
      [workspace.key, "agent-a"],
    ]);
    dispatch("tab.close-right");
    dispatch("tab.close-left");
    expect(fixtures.closeTabs).toHaveBeenCalledExactlyOnceWith(workspace.key, ["agent-b"], "right");
    act(() => useWorkspaceLayoutStore.getState().selectTabInPane(workspace.key, "main", "agent-b"));
    dispatch("tab.close-left");
    dispatch("tab.close-others");
    dispatch("tab.close-current");
    expect(fixtures.closeTabs.mock.calls).toEqual([
      [workspace.key, ["agent-b"], "right"],
      [workspace.key, ["agent-a"], "left"],
      [workspace.key, ["agent-a"], "others"],
    ]);
    expect(fixtures.storeCalls.closeTab).toHaveBeenCalledExactlyOnceWith(workspace.key, "agent-b");
    view.rerender(
      <WorkspaceScreen workspace={workspace} model={workspaceModel} isFocused={false} />,
    );
    expect(actionRegistry.dispatch("paseo/workspace.tab.close-current")).toBe(false);
    expect(fixtures.storeCalls.closeTab).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(actionRegistry.canDispatch("paseo/workspace.tab.next")).toBe(false);
  });
  it("recovers from an inspection failure and a refused restore, holding the archive gate until the restored pane takes focus", async () => {
    fixtures.archiveFailed = true;
    useRouteSnapshot.setState({ connectionStatus: "online" });
    const active = Promise.withResolvers<void>();
    stableClient.inspectWorkspaceRecovery
      .mockRejectedValueOnce(new Error("Archive index unavailable"))
      .mockResolvedValueOnce({
        kind: "recoverable",
        workspaceId: workspace.workspaceId,
        workspaceName: "Refactor parser",
        action: "restore",
        branch: "topic/parser",
      });
    stableClient.restoreWorkspace
      .mockRejectedValueOnce(new Error("Branch checked out elsewhere"))
      .mockReturnValueOnce(active.promise);
    renderWorkspaceScreen(
      <WorkspaceScreen workspace={workspace} model={workspaceModel} isFocused />,
    );
    expect((await screen.findByText("Couldn't check workspace")).textContent).toBe(
      "Couldn't check workspace",
    );
    expect(screen.getByText("Archive index unavailable").textContent).toBe(
      "Archive index unavailable",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect((await screen.findByTestId("workspace-archived-name")).textContent).toBe(
      "Refactor parser",
    );
    expect(stableClient.inspectWorkspaceRecovery.mock.calls).toEqual([
      [workspace.workspaceId],
      [workspace.workspaceId],
    ]);
    expect(screen.getByTestId("workspace-archived-branch").textContent).toContain("topic/parser");
    expect(screen.queryByText("Archive index unavailable")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Unarchive/ }));
    expect((await screen.findByText("Unarchiving...")).textContent).toBe("Unarchiving...");
    expect((await screen.findByTestId("workspace-recovery-error")).textContent).toBe(
      "Branch checked out elsewhere",
    );
    fireEvent.click(screen.getByTestId("workspace-recovery-action"));
    await waitFor(() => expect(stableClient.restoreWorkspace).toHaveBeenCalledTimes(2));
    expect(stableClient.restoreWorkspace.mock.calls).toEqual([
      [workspace.workspaceId],
      [workspace.workspaceId],
    ]);
    expect(screen.queryByTestId("workspace-recovery-error")).toBeNull();
    act(setReadyWorkspaceFixtures);
    expect(screen.getByTestId("workspace-archived-name").textContent).toBe("Refactor parser");
    await act(async () => active.resolve());
    await waitFor(() => expect(screen.queryByTestId("workspace-recovery-action")).toBeNull());
    expect(screen.getByTestId("pane-agent-a").getAttribute("aria-disabled")).toBe("false");
    expect(fixtures.storeCalls.setFocusedAgentId).toHaveBeenLastCalledWith(
      workspace.serverId,
      "alpha",
    );
  });
  it("dismisses an unavailable workspace to the host, or back to the existing route", async () => {
    fixtures.archiveFailed = true;
    useRouteSnapshot.setState({ connectionStatus: "online" });
    stableClient.inspectWorkspaceRecovery.mockResolvedValueOnce({
      kind: "unavailable",
      workspaceId: workspace.workspaceId,
      reason: "missing",
      message: "The checkout was removed",
    });
    renderWorkspaceScreen(
      <WorkspaceScreen workspace={workspace} model={workspaceModel} isFocused />,
    );
    expect((await screen.findByText("Workspace unavailable")).textContent).toBe(
      "Workspace unavailable",
    );
    expect(screen.getByText("The checkout was removed").textContent).toBe(
      "The checkout was removed",
    );
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(fixtures.router.replace).toHaveBeenCalledExactlyOnceWith("/h/host-a");
    fixtures.router.canGoBack.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(fixtures.router.back).toHaveBeenCalledTimes(1);
    expect(fixtures.router.replace).toHaveBeenCalledTimes(1);
  });
  it("opens the workspace menu, reports clipboard failures and imports a session into the focused pane", async () => {
    setReadyWorkspaceFixtures();
    const open = vi.spyOn(useWorkspaceLayoutStore.getState(), "openTab");
    const view = renderWorkspaceScreen(
      <WorkspaceScreen workspace={workspace} model={workspaceModel} isFocused />,
    );
    const trigger = screen.getByTestId("workspace-header-menu-trigger");
    expect(trigger.getAttribute("aria-label")).toBe("Workspace actions");
    fireEvent.click(trigger);
    const menu = within(screen.getByRole("menu"));
    fixtures.clipboard.mockRejectedValueOnce(new Error("clipboard unavailable"));
    await act(async () => {
      fireEvent.click(menu.getByRole("menuitem", { name: "Copy workspace path" }));
    });
    expect(stableToast.error).toHaveBeenCalledExactlyOnceWith("Copy failed");
    expect(stableToast.copied).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(menu.getByText("Copy workspace path"));
      fireEvent.click(menu.getByText("Copy branch name"));
    });
    expect(fixtures.clipboard.mock.calls).toEqual([
      ["/repo/project-a"],
      ["/repo/project-a"],
      ["main"],
    ]);
    expect(stableToast.copied.mock.calls).toEqual([["Workspace path"], ["Branch name"]]);
    fireEvent.click(menu.getByText("Import session"));
    expect(screen.getByRole("dialog", { name: "Import session" }).textContent).toContain(
      "/repo/project-a",
    );
    view.rerender(
      <WorkspaceScreen workspace={workspace} model={workspaceModel} isFocused={false} />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    view.rerender(<WorkspaceScreen workspace={workspace} model={workspaceModel} isFocused />);
    fireEvent.click(screen.getByRole("button", { name: "Import selected" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(open).toHaveBeenCalledExactlyOnceWith({
      workspaceKey: workspace.key,
      target: { kind: "agent", agentId: "imported" },
      intent: "reveal",
      placement: { mode: "focused" },
    });
    const imported = screen.getByRole("region", { name: "imported" });
    expect(fixtures.storeCalls.revealWorkspaceTab).toHaveBeenCalledExactlyOnceWith(
      workspace.key,
      open.mock.results[0].value,
    );
    expect(imported.getAttribute("aria-disabled")).toBe("false");
    fireEvent.click(menu.getByText("Show setup"));
    expect(open).toHaveBeenLastCalledWith({
      workspaceKey: workspace.key,
      target: { kind: "setup", workspaceId: workspace.workspaceId },
      intent: "reveal",
      placement: { mode: "focused" },
    });
    expect(screen.getByTestId("content-setup").textContent).toBe("setup");
  });
  it("opens chat source links with their ranges and origin, then copies and reveals the active file", async () => {
    setReadyWorkspaceFixtures();
    const open = vi.spyOn(useWorkspaceLayoutStore.getState(), "openTab");
    renderWorkspaceScreen(
      <WorkspaceScreen workspace={workspace} model={workspaceModel} isFocused />,
    );
    const target = { kind: "file", path: "src/model.ts", lineStart: 14, lineEnd: 18 };
    fireEvent.click(screen.getByRole("button", { name: "Open beside" }));
    expect(fixtures.beside).toHaveBeenCalledExactlyOnceWith({
      workspaceKey: workspace.key,
      target,
      parentTabId: "agent-a",
    });
    fireEvent.click(screen.getByRole("button", { name: "Open preferred" }));
    expect(fixtures.preferred).toHaveBeenCalledExactlyOnceWith({
      workspaceKey: workspace.key,
      target,
      parentTabId: "agent-a",
      preferences: false,
      source: "chatFiles",
    });
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Open file" }));
    expect(open).toHaveBeenCalledExactlyOnceWith({
      workspaceKey: workspace.key,
      target,
      intent: "reveal",
      parentTabId: "agent-a",
      placement: { mode: "focused" },
    });
    expect(screen.getByTestId("content-file").textContent).toBe("src/model.ts");
    expect(fixtures.storeCalls.revealWorkspaceTab).toHaveBeenCalledExactlyOnceWith(
      workspace.key,
      open.mock.results[0].value,
    );
    await act(async () => {
      dispatch("tab.copy-file-path");
    });
    expect(fixtures.clipboard).toHaveBeenCalledExactlyOnceWith("/repo/project-a/src/model.ts");
    expect(stableToast.copied).toHaveBeenCalledExactlyOnceWith("Path");
    fixtures.revealFile.mockResolvedValueOnce(false);
    await act(async () => {
      dispatch("tab.reveal-in-files");
    });
    expect(stableToast.error).toHaveBeenCalledExactlyOnceWith("File not found in Files");
    await act(async () => {
      dispatch("tab.reveal-in-files");
    });
    expect(fixtures.revealFile).toHaveBeenCalledTimes(2);
    expect(fixtures.revealFile).toHaveBeenLastCalledWith(
      { workspace, workspaceRoot: "/repo/project-a" },
      "src/model.ts",
    );
    expect(fixtures.openExplorer).toHaveBeenLastCalledWith({
      isCompact: false,
      workspaceKey: workspace.key,
      view: "files",
    });
    expect(stableToast.error).toHaveBeenCalledTimes(1);
  });
  it("uses the selected agent's provider id and retries a rename after the host rejects it", async () => {
    setReadyWorkspaceFixtures();
    const session = stableSessionState.sessions["host-a"];
    renderWorkspaceScreen(
      <WorkspaceScreen workspace={workspace} model={workspaceModel} isFocused />,
    );
    dispatch("tab.copy-resume-command");
    expect(stableToast.error).toHaveBeenCalledExactlyOnceWith("Resume ID not available");
    session.agents.set("alpha", {
      title: "Investigate failures",
      provider: "codex",
      runtimeInfo: { sessionId: "run-42" },
    });
    await act(async () => {
      dispatch("tab.copy-resume-command");
      dispatch("tab.copy-id");
    });
    expect(fixtures.clipboard.mock.calls).toEqual([["codex resume run-42"], ["alpha"]]);
    expect(stableToast.copied.mock.calls).toEqual([["resume command"], ["Agent ID"]]);
    stableClient.updateAgent
      .mockRejectedValueOnce(new Error("Title already in use"))
      .mockResolvedValueOnce(undefined);
    dispatch("tab.rename-current");
    const modal = within(screen.getByRole("dialog", { name: "Rename agent" }));
    expect(modal.getByRole("textbox")).toHaveProperty("value", "Investigate failures");
    fireEvent.change(modal.getByRole("textbox"), { target: { value: "First draft" } });
    await act(async () => {
      fireEvent.click(modal.getByRole("button", { name: "Rename" }));
    });
    expect(modal.getByText("Title already in use").textContent).toBe("Title already in use");
    fireEvent.change(modal.getByRole("textbox"), { target: { value: "  Fixed title  " } });
    expect(modal.queryByText("Title already in use")).toBeNull();
    await act(async () => {
      fireEvent.click(modal.getByRole("button", { name: "Rename" }));
    });
    expect(stableClient.updateAgent.mock.calls).toEqual([
      ["alpha", { name: "First draft" }],
      ["alpha", { name: "Fixed title" }],
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("retries a disconnected agent reload using its own cursor and reports divergent history before a clean refresh", async () => {
    setReadyWorkspaceFixtures();
    useRouteSnapshot.setState({ connectionStatus: "offline" });
    stableSessionState.sessions["host-a"].agentTimelineCursor.set("alpha", {
      epoch: "history-1",
      endSeq: 19,
    });
    renderWorkspaceScreen(
      <WorkspaceScreen workspace={workspace} model={workspaceModel} isFocused />,
    );
    dispatch("tab.reload-current");
    expect(stableToast.error).toHaveBeenCalledExactlyOnceWith("Host is not connected");
    expect(stableClient.refreshAgent).not.toHaveBeenCalled();
    act(() => useRouteSnapshot.setState({ connectionStatus: "online" }));
    const pending = Promise.withResolvers<{ historyDiverged: boolean }>();
    stableClient.refreshAgent
      .mockRejectedValueOnce(new Error("Provider busy"))
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ historyDiverged: false });
    await act(async () => {
      dispatch("tab.reload-current");
    });
    expect(stableToast.error).toHaveBeenLastCalledWith("Provider busy");
    expect(fixtures.fetchTimeline).not.toHaveBeenCalled();
    dispatch("tab.reload-current");
    expect(stableToast.show).toHaveBeenLastCalledWith("Reloading agent...", { durationMs: null });
    await act(async () => pending.resolve({ historyDiverged: true }));
    expect(fixtures.fetchTimeline).toHaveBeenCalledExactlyOnceWith("host-a", "alpha", {
      direction: "tail",
      projection: "projected",
      wholeTurns: true,
      limit: 40,
      cursor: { epoch: "history-1", seq: 19 },
    });
    expect(stableToast.show).toHaveBeenLastCalledWith(
      "Reloaded agent, but the provider's history doesn't match this chat, so it wasn't synced",
      { variant: "warning" },
    );
    act(() => useWorkspaceLayoutStore.getState().selectTabInPane(workspace.key, "main", "agent-b"));
    await act(async () => {
      dispatch("tab.reload-current");
    });
    expect(stableClient.refreshAgent.mock.calls).toEqual([["alpha"], ["alpha"], ["beta"]]);
    expect(fixtures.fetchTimeline).toHaveBeenLastCalledWith("host-a", "beta", {
      direction: "tail",
      projection: "projected",
      wholeTurns: true,
      limit: 40,
    });
    expect(stableToast.show).toHaveBeenLastCalledWith("Reloaded agent", { variant: "success" });
  });
  it("opens launcher destinations and releases the workspace URL target when unmounted", async () => {
    setReadyWorkspaceFixtures();
    const open = vi.spyOn(useWorkspaceLayoutStore.getState(), "openTab");
    const view = renderWorkspaceScreen(
      <WorkspaceScreen workspace={workspace} model={workspaceModel} isFocused />,
    );
    dispatch("tab.target.files");
    dispatch("tab.open.changes");
    expect(fixtures.openExplorer.mock.calls).toEqual([
      [{ isCompact: false, workspaceKey: workspace.key, view: "files" }],
      [{ isCompact: false, workspaceKey: workspace.key, view: "changes" }],
    ]);
    dispatch("tab.open.pull-request");
    expect(fixtures.pullRequest).toHaveBeenCalledExactlyOnceWith({
      isCompact: false,
      workspaceKey: workspace.key,
      destination: "main",
    });
    dispatch("tab.open.pull-request.side-pane");
    expect(fixtures.beside).toHaveBeenCalledExactlyOnceWith({
      workspaceKey: workspace.key,
      target: { kind: "pull_request" },
    });
    dispatch("tab.open.pull-request.focused-pane");
    expect(open).toHaveBeenLastCalledWith({
      workspaceKey: workspace.key,
      intent: "reveal",
      target: { kind: "pull_request" },
      placement: { mode: "pane", paneId: "main" },
    });
    dispatch("tab.menu.open");
    expect(screen.getByTestId("workspace-new-tab-agent").textContent).toContain("Agent");
    fireEvent.click(screen.getByTestId("workspace-new-tab-agent"));
    expect(screen.getByTestId("content-draft").textContent).toBe("draft");
    dispatch("terminal.new");
    await waitFor(() =>
      expect(stableClient.createTerminal).toHaveBeenCalledExactlyOnceWith(
        "/repo/project-a",
        undefined,
        undefined,
        { workspaceId: "workspace-a", defaultColors: { foreground: "#eee", background: "#222" } },
      ),
    );
    expect(open).toHaveBeenLastCalledWith({
      workspaceKey: workspace.key,
      target: { kind: "terminal", terminalId: "term-a" },
      placement: { mode: "focused" },
      intent: "reveal",
    });
    expect(fixtures.storeCalls.setFocusedTerminalId).toHaveBeenLastCalledWith("host-a", "term-a");
    await act(async () => {
      dispatch("tab.copy-id");
    });
    expect(fixtures.clipboard).toHaveBeenCalledExactlyOnceWith("term-a");
    expect(stableToast.copied).toHaveBeenCalledExactlyOnceWith("Terminal ID");
    view.rerender(
      <WorkspaceScreen workspace={workspace} model={workspaceModel} isFocused={false} />,
    );
    const url = "https://docs.invalid/notes";
    act(() => {
      expect(openUrlInWorkspaceTab(url)).toBe(true);
    });
    expect(fixtures.navigate).toHaveBeenCalledExactlyOnceWith({
      serverId: workspace.serverId,
      workspaceId: workspace.workspaceId,
    });
    expect(fixtures.createBrowser).toHaveBeenCalledExactlyOnceWith({
      initialUrl: url,
      profileSlug: undefined,
    });
    expect(open).toHaveBeenLastCalledWith({
      workspaceKey: workspace.key,
      intent: "reveal",
      target: { kind: "browser", browserId: "web-preview" },
      placement: { mode: "focused" },
    });
    view.unmount();
    expect(openUrlInWorkspaceTab(url)).toBe(false);
    expect(fixtures.createBrowser).toHaveBeenCalledTimes(1);
  });
  it("queues terminal creation while disconnected and replaces only the launcher slot after a spawn retry", async () => {
    setReadyWorkspaceFixtures();
    useRouteSnapshot.setState({ connectionStatus: "offline" });
    const replaceTab = vi.spyOn(useWorkspaceLayoutStore.getState(), "replaceTab");
    stableClient.createTerminal.mockResolvedValueOnce({
      requestId: "failed",
      terminal: null,
      error: "Shell unavailable",
    });
    renderWorkspaceScreen(
      <WorkspaceScreen workspace={workspace} model={workspaceModel} isFocused />,
    );
    dispatch("terminal.new");
    dispatch("terminal.new");
    expect(stableToast.show).toHaveBeenCalledExactlyOnceWith(
      "Preparing workspace, opening terminal when ready...",
    );
    expect(stableClient.createTerminal).not.toHaveBeenCalled();
    act(() => useRouteSnapshot.setState({ connectionStatus: "online" }));
    await waitFor(() =>
      expect(stableToast.error).toHaveBeenCalledExactlyOnceWith("Shell unavailable"),
    );
    expect(stableClient.createTerminal).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("region", { name: "alpha" }).textContent).toBe("workspace-a");
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    const before = collectAllPanes(
      useWorkspaceLayoutStore.getState().layoutByWorkspace[workspace.key].root,
    )[0];
    fireEvent.click(screen.getByTestId("workspace-new-tab-terminal"));
    await waitFor(() =>
      expect(replaceTab).toHaveBeenCalledExactlyOnceWith(
        workspace.key,
        before.focusedTabId,
        { kind: "terminal", terminalId: "term-a" },
        undefined,
      ),
    );
    expect(stableClient.createTerminal).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("workspace-new-tab-panel")).toBeNull();
    expect(screen.getByTestId("content-terminal").textContent).toBe("terminal");
    expect(
      collectAllPanes(useWorkspaceLayoutStore.getState().layoutByWorkspace[workspace.key].root)[0]
        .tabIds,
    ).toEqual(before.tabIds);
  });
  it("seeds one failed setup behind the conversation and reveals it without duplicating it", () => {
    setReadyWorkspaceFixtures();
    useRouteSnapshot.setState({ workspace: { ...workspaceDescriptor, setupStatus: "failed" } });
    const open = vi.spyOn(useWorkspaceLayoutStore.getState(), "openTab");
    const view = renderWorkspaceScreen(
      <WorkspaceScreen workspace={workspace} model={workspaceModel} isFocused />,
    );
    expect(open).toHaveBeenCalledExactlyOnceWith({
      workspaceKey: workspace.key,
      target: { kind: "setup", workspaceId: workspace.workspaceId },
      intent: "background",
      placement: { mode: "prefer", paneId: "main" },
    });
    expect(screen.getByTestId("pane-agent-a").getAttribute("aria-disabled")).toBe("false");
    view.rerender(
      <WorkspaceScreen workspace={workspace} model={workspaceModel} isFocused={false} />,
    );
    view.rerender(<WorkspaceScreen workspace={workspace} model={workspaceModel} isFocused />);
    expect(open).toHaveBeenCalledTimes(1);
    dispatch("setup.show");
    expect(screen.getByTestId("content-setup").textContent).toBe("setup");
    expect(
      collectAllPanes(useWorkspaceLayoutStore.getState().layoutByWorkspace[workspace.key].root)[0]
        .tabIds,
    ).toHaveLength(3);
  });
  it("opens pane-local child conversations and comparisons without moving work to the other pane", () => {
    fixtures.splits = true;
    setReadyWorkspaceFixtures();
    const open = vi.spyOn(useWorkspaceLayoutStore.getState(), "openTab");
    renderWorkspaceScreen(
      <WorkspaceScreen workspace={workspace} model={workspaceModel} isFocused />,
    );
    const main = within(screen.getByTestId("workspace-pane-main"));
    dispatch("pane.split.right");
    const other = screen.getByTestId("workspace-new-tab-panel");
    fireEvent.click(main.getByRole("button", { name: "View child" }));
    expect(open).toHaveBeenCalledExactlyOnceWith({
      workspaceKey: workspace.key,
      target: { kind: "agent", agentId: "child" },
      intent: "reveal",
      placement: { mode: "pane", paneId: "main" },
    });
    expect(main.getByRole("region", { name: "child" }).getAttribute("aria-disabled")).toBe("false");
    fireEvent.click(main.getByRole("button", { name: "View diff" }));
    expect(open).toHaveBeenLastCalledWith({
      workspaceKey: workspace.key,
      target: { kind: "working_diff" },
      intent: "reveal",
      parentTabId: open.mock.results[0].value,
      placement: { mode: "pane", paneId: "main" },
    });
    expect(main.getByTestId("content-working_diff").textContent).toBe("working_diff");
    expect(screen.getByTestId("workspace-new-tab-panel")).toBe(other);
    expect(fixtures.storeCalls.revealWorkspaceTab).toHaveBeenCalledTimes(2);
  });
});
