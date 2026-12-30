/** @vitest-environment jsdom */

import React, { useCallback, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface ExplorerTestDirectory {
  path: string;
  entries: Array<{
    name: string;
    path: string;
    kind: "file" | "directory";
    size: number;
    modifiedAt: string;
  }>;
}

interface ExplorerTestState {
  directories: Map<string, ExplorerTestDirectory>;
  pendingRequest: { path: string; mode: "list" } | null;
  isLoading: boolean;
  lastError: string | null;
  selectedEntryPath: string | null;
  history: string[];
  lastVisitedPath: string;
  currentPath: string;
}

const testWorkspace = { serverId: "host-a", workspaceId: "workspace-a", key: "host-a:workspace-a" };

const actions = vi.hoisted(() => ({
  requestDirectoryListing: vi.fn(async () => undefined),
  selectExplorerEntry: vi.fn(),
  renameEntry: vi.fn(),
  deleteEntry: vi.fn(),
  keyboardDismiss: vi.fn(),
}));
const explorer = vi.hoisted(() => {
  const state: ExplorerTestState = {
    directories: new Map(),
    pendingRequest: null,
    isLoading: false,
    lastError: "Permission denied",
    selectedEntryPath: null,
    history: ["."],
    lastVisitedPath: ".",
    currentPath: ".",
  };
  return { state };
});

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
  Keyboard: { dismiss: actions.keyboardDismiss },
  StyleSheet: { create: (styles: unknown) => styles },
  Platform: {
    OS: "web",
    select: (values: Record<string, unknown>) => values.web ?? values.default,
  },
  FlatList: ({
    data,
    renderItem,
  }: {
    data?: unknown[];
    renderItem: (info: { item: unknown; index: number }) => ReactNode;
  }) => (
    <div>
      {(data ?? []).map((item, index) => {
        const key = typeof item === "object" ? JSON.stringify(item) : String(item);
        return <div key={key}>{renderItem({ item, index })}</div>;
      })}
    </div>
  ),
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
  StyleSheet: {
    create: (factory: unknown) =>
      typeof factory === "function"
        ? { draftPlaceholder: { color: "#888" }, draftInput: {} }
        : factory,
  },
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
vi.mock("@/components/ui/text-input", () => ({
  EditingTextInput: ({
    initialValue,
    onChangeText,
    onSubmitEditing,
    onBlur,
    testID,
  }: {
    initialValue?: string;
    onChangeText?: (value: string) => void;
    onSubmitEditing?: () => void;
    onBlur?: () => void;
    testID?: string;
  }) => {
    const handleChange = useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => onChangeText?.(event.target.value),
      [onChangeText],
    );
    const handleKeyDown = useCallback(
      (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Enter") onSubmitEditing?.();
      },
      [onSubmitEditing],
    );
    return (
      <input
        defaultValue={initialValue}
        data-testid={testID}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onBlur={onBlur}
      />
    );
  },
}));
vi.mock("@/components/material-file-icon", () => ({ MaterialFileIcon: () => null }));
vi.mock("@/components/tree-primitives", () => ({
  TreeChevron: () => null,
  TreeIndentGuides: () => null,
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
vi.mock("@/components/file-actions-menu", () => ({
  FileActionsContextMenuContent: ({
    onRename,
    onDelete,
    testIDPrefix,
  }: {
    onRename?: () => void;
    onDelete?: () => void;
    testIDPrefix?: string;
  }) => (
    <>
      {onRename ? (
        <button type="button" data-testid={`${testIDPrefix}-rename`} onClick={onRename}>
          rename
        </button>
      ) : null}
      {onDelete ? (
        <button type="button" data-testid={`${testIDPrefix}-delete`} onClick={onDelete}>
          delete
        </button>
      ) : null}
    </>
  ),
}));
vi.mock("@/components/ui/context-menu", () => ({
  ContextMenu: ({ children }: { children?: ReactNode }) => children,
  ContextMenuTrigger: ({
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
    duplicateEntry: vi.fn(),
    selectExplorerEntry: actions.selectExplorerEntry,
    renameEntry: actions.renameEntry,
    deleteEntry: actions.deleteEntry,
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
  flattenExplorerTree: ({ directories }: { directories: Map<string, { entries: unknown[] }> }) => {
    const root = directories.get(".");
    return root ? root.entries.map((entry) => ({ entry, depth: 0 })) : [];
  },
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

describe("FileExplorerPane lane U70i", () => {
  beforeEach(() => {
    explorer.state = {
      directories: new Map([
        [
          ".",
          {
            path: ".",
            entries: [
              { name: "notes.md", path: "notes.md", kind: "file", size: 8, modifiedAt: "now" },
            ],
          },
        ],
      ]),
      pendingRequest: null,
      isLoading: false,
      lastError: null,
      selectedEntryPath: "notes.md",
      history: ["."],
      lastVisitedPath: ".",
      currentPath: ".",
    };
    actions.requestDirectoryListing.mockReset().mockResolvedValue(undefined);
    actions.selectExplorerEntry.mockReset();
    actions.renameEntry.mockReset().mockResolvedValue({ success: true, renamedPath: "renamed.md" });
    actions.deleteEntry.mockReset().mockResolvedValue({ success: true });
    actions.keyboardDismiss.mockReset();
  });

  afterEach(() => cleanup());

  it("opens a loaded file row and updates selection through the real row interaction", async () => {
    const onOpenFile = vi.fn();
    render(
      <FileExplorerPane workspace={testWorkspace} workspaceRoot="/repo" onOpenFile={onOpenFile} />,
    );

    fireEvent.click(screen.getByText("notes.md"));

    expect(actions.selectExplorerEntry).toHaveBeenCalledWith("notes.md");
    expect(onOpenFile).toHaveBeenCalledWith("notes.md");
    expect(actions.keyboardDismiss).toHaveBeenCalledOnce();
    expect(actions.keyboardDismiss.mock.invocationCallOrder[0]).toBeLessThan(
      onOpenFile.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
  });

  it("renames a selected file and routes the renamed path to selection and opening", async () => {
    const onOpenFile = vi.fn();
    render(
      <FileExplorerPane workspace={testWorkspace} workspaceRoot="/repo" onOpenFile={onOpenFile} />,
    );

    await waitFor(() =>
      expect(screen.getByTestId("file-explorer-row-0-rename").getAttribute("data-testid")).toBe(
        "file-explorer-row-0-rename",
      ),
    );
    fireEvent.click(screen.getByTestId("file-explorer-row-0-rename"));
    const input = screen.getByTestId("file-explorer-name-input");
    fireEvent.change(input, { target: { value: "renamed.md" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await Promise.resolve();
    await Promise.resolve();
    expect(actions.renameEntry).toHaveBeenCalledWith({ path: "notes.md", name: "renamed.md" });
    expect(actions.selectExplorerEntry).toHaveBeenCalledWith("renamed.md");
    expect(onOpenFile).toHaveBeenCalledWith("renamed.md");
  });
});
