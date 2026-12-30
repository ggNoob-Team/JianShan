/** @vitest-environment jsdom */

import React, { type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const testWorkspace = { serverId: "host-a", workspaceId: "workspace-a", key: "host-a:workspace-a" };

const actions = vi.hoisted(() => ({
  requestDirectoryListing: vi.fn(async () => undefined),
  selectExplorerEntry: vi.fn(),
}));
const explorer = vi.hoisted(() => ({
  state: {
    directories: new Map(),
    pendingRequest: null,
    isLoading: false,
    lastError: "Permission denied",
    selectedEntryPath: null,
    history: [],
    lastVisitedPath: null,
    currentPath: ".",
  },
}));

vi.mock("react-native-gesture-handler", () => ({
  Gesture: { Pan: () => ({}) },
  GestureDetector: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("expo-modules-core", () => ({
  requireOptionalNativeModule: () => null,
  requireNativeModule: () => ({}),
}));
vi.mock("expo-constants", () => ({ default: { expoConfig: { version: "0.0.0" } } }));
vi.mock("@tanstack/react-query", () => ({
  QueryClient: function QueryClient() {},
  useQuery: () => ({ data: undefined, isFetching: false, isError: false }),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => null,
  useHostRuntimeConnectionStatus: () => "offline",
}));
vi.mock("@/file-explorer/filter", () => ({
  clearFileFilter: () => undefined,
  FileFilterField: () => null,
  FileFilterResults: () => null,
  useFileFilterQuery: () => "",
  useRefreshFileFilterResults: () => () => undefined,
}));
vi.mock("@/stores/session-store-hooks", () => ({ useWorkspaceFields: () => null }));
vi.mock("@/workspace/file-actions", () => ({
  useWorkspaceFileActions: () => ({
    openFile: () => undefined,
    openFileToSide: () => undefined,
    addToChat: () => undefined,
    downloadFile: () => undefined,
    revealEntry: () => undefined,
  }),
}));
vi.mock("@/file-explorer/use-scroll-to-revealed-entry", () => ({
  useScrollToRevealedEntry: () => ({ onLayout: () => undefined }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => undefined },
}));
vi.mock("react-native", () => ({
  NativeModules: {},
  Animated: { View: "div", createAnimatedComponent: (component: unknown) => component },
  UIManager: { setLayoutAnimationEnabledExperimental: () => undefined },
  StyleSheet: { create: (styles: unknown) => styles },
  Platform: {
    OS: "web",
    select: (values: Record<string, unknown>) => values.web ?? values.default,
  },
  FlatList: () => null,
  Pressable: ({
    children,
    onPress,
    testID,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    testID?: string;
  }) => (
    <button type="button" onClick={onPress} data-testid={testID}>
      {children}
    </button>
  ),
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  View: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: (factory: unknown) => (typeof factory === "function" ? {} : factory) },
  useUnistyles: () => ({
    theme: {
      colors: { foregroundMuted: "#aaa", foregroundExtraMuted: "#888" },
      iconSize: { sm: 16 },
    },
  }),
  withUnistyles: (Component: React.ComponentType<Record<string, unknown>>) => Component,
}));
vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native-reanimated")>();
  return {
    ...actual,
    default: {
      ...actual.default,
      View: "div",
      createAnimatedComponent: (component: unknown) => component,
    },
    Keyframe: actual.Keyframe,
  };
});
vi.mock("lucide-react-native", () => {
  const Icon = () => <span />;
  return {
    ChevronDown: Icon,
    Eye: Icon,
    EyeOff: Icon,
    FilePlus: Icon,
    FolderPlus: Icon,
    RotateCw: Icon,
    Upload: Icon,
  };
});
vi.mock("@/components/ui/text-input", () => ({ EditingTextInput: () => <input /> }));
vi.mock("@/components/material-file-icon", () => ({ MaterialFileIcon: () => null }));
vi.mock("@/components/tree-primitives", () => ({
  TreeChevron: () => null,
  treeRowPaddingLeft: () => ({}),
  workspaceTreeRowStyles: {},
  WORKSPACE_TREE_ICON_LABEL_GAP: 4,
  WORKSPACE_TREE_ICON_SIZE: 16,
  WORKSPACE_TREE_LOADING_ICON_SIZE: 12,
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="loading-spinner" />,
}));
vi.mock("@/components/ui/pane-content-toolbar", () => ({
  PaneContentToolbar: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  paneContentToolbarIconSize: () => 16,
  paneContentToolbarTrailingPadding: () => 0,
  ToolbarButton: ({
    children,
    onPress,
    testID,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    testID?: string;
  }) => (
    <button type="button" onClick={onPress} data-testid={testID}>
      {children}
    </button>
  ),
  ToolbarControls: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/ui/overlay-scrollbar/use-overlay-flat-list-scrollbar", () => ({
  useOverlayFlatListScrollbar: () => ({
    enabled: false,
    overlay: null,
    onLayout: vi.fn(),
    onScroll: vi.fn(),
    onContentSizeChange: vi.fn(),
  }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: Object.assign(
    (selector: (state: unknown) => unknown) =>
      selector({
        sessions: {
          "host-a": {
            fileExplorer: { get: () => explorer.state },
            serverInfo: {
              features: {
                fsEntryOps: true,
                fsEntryDuplicate: true,
                fsEntryUpload: true,
                fsEntryUploadResume: true,
              },
            },
          },
        },
      }),
    { getState: () => ({ sessions: {} }) },
  ),
}));
vi.mock("@/components/file-actions-menu", () => ({ FileActionsContextMenuContent: () => null }));
vi.mock("@/components/ui/context-menu", () => ({
  ContextMenu: ({ children }: { children?: ReactNode }) => children,
  ContextMenuTrigger: ({ children }: { children?: ReactNode }) => children,
  useContextMenu: () => ({ open: vi.fn() }),
}));
vi.mock("@/hooks/use-file-download", () => ({ useFileDownload: () => vi.fn() }));
vi.mock("@/hooks/use-file-upload", () => ({
  useFileUpload: () => ({
    isUploading: false,
    uploadFiles: vi.fn(),
    resumeUpload: vi.fn(),
    dismissUpload: vi.fn(),
  }),
}));
vi.mock("@/components/file-upload-progress-list", () => ({ FileUploadProgressList: () => null }));
vi.mock("@/hooks/use-file-explorer-actions", () => ({
  buildWorkspaceExplorerStateKey: () => "host-a:workspace-a:/repo",
  useFileExplorerActions: () => ({
    requestDirectoryListing: actions.requestDirectoryListing,
    createEntry: vi.fn(),
    renameEntry: vi.fn(),
    duplicateEntry: vi.fn(),
    deleteEntry: vi.fn(),
    selectExplorerEntry: actions.selectExplorerEntry,
  }),
}));
vi.mock("@/hooks/use-is-local-daemon", () => ({ useIsLocalDaemon: () => false }));
vi.mock("@/stores/panel-store", () => ({
  selectExpandedPathsForWorkspace: () => [],
  usePanelStore: (selector: (state: unknown) => unknown) =>
    selector({
      explorerSortOption: "name",
      explorerShowHiddenFiles: false,
      setExplorerSortOption: vi.fn(),
      toggleExplorerShowHiddenFiles: vi.fn(),
      expandedPathsByWorkspace: {},
      setExpandedPathsForWorkspace: vi.fn(),
    }),
}));
vi.mock("@/utils/clipboard", () => ({ copyToClipboard: vi.fn() }));
vi.mock("@/utils/explorer-paths", () => ({
  buildAbsoluteExplorerPath: (root: string, path: string) => `${root}/${path}`,
}));
vi.mock("@/file-explorer/visibility", () => ({ isHiddenExplorerPath: () => false }));
vi.mock("@/file-explorer/tree", () => ({
  flattenExplorerTree: () => [],
  reconcileRestoredExpandedPaths: () => [],
  restoreExpandedDirectories: () => [],
  setExpandedDirectoryPath: () => [],
  showHiddenFilesAndRestoreExpandedDirectories: () => [],
}));
vi.mock("@/attachments/use-workspace-file-drag-source", () => ({
  useWorkspaceFileDragSource: () => null,
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: vi.fn() }));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: vi.fn() }) }));
vi.mock("@/workspace/desktop-open-targets", () => ({
  openDesktopTarget: vi.fn(),
  useDesktopOpenTargets: () => ({ targets: [] }),
}));
vi.mock("@/workspace/open-in-editor/directory", () => ({ useOpenDirectoryInEditor: () => null }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/constants/platform", () => ({ isWeb: true }));

import { FileExplorerPane } from "./file-explorer-pane";

describe("FileExplorerPane lane S workflow", () => {
  beforeEach(() => {
    explorer.state = {
      directories: new Map(),
      pendingRequest: null,
      isLoading: false,
      lastError: "Permission denied",
      selectedEntryPath: null,
      history: [],
      lastVisitedPath: null,
      currentPath: ".",
    };
    actions.requestDirectoryListing.mockClear();
    actions.selectExplorerEntry.mockClear();
  });

  afterEach(() => cleanup());

  it("keeps the visible failure actionable and retries the workspace root", () => {
    render(<FileExplorerPane workspace={testWorkspace} workspaceRoot="/repo" />);

    expect(screen.getByText("Permission denied")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "workspace.fileExplorer.actions.retry" }));
    expect(actions.requestDirectoryListing).toHaveBeenCalledWith(".", {
      recordHistory: false,
      setCurrentPath: false,
    });
  });

  it("shows the unavailable state when no workspace root is available", () => {
    render(<FileExplorerPane workspace={testWorkspace} workspaceRoot="   " />);

    expect(screen.getByText("workspace.fileExplorer.states.unavailable")).not.toBeNull();
    expect(screen.queryByText("Permission denied")).toBeNull();
  });
});
