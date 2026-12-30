/** @vitest-environment jsdom */
import React, { useCallback, useState, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ParsedDiffFile } from "@getpaseo/protocol/messages";
import { ChangesSurface } from "./diff-pane";

const testWorkspace = { serverId: "host", workspaceId: "workspace", key: "host:workspace" };

const state = vi.hoisted(() => ({
  diff: {
    status: {
      isGit: true,
      isDirty: true,
      currentBranch: "feature/review",
      baseRef: "refs/remotes/origin/main",
      aheadBehind: { ahead: 2, behind: 0 },
    },
    isStatusLoading: false,
    isGit: true,
    notGit: false,
    statusErrorMessage: null as string | null,
    baseRef: "refs/remotes/origin/main" as string | undefined,
    currentBranchName: "feature/review" as string | null,
    diffMode: "uncommitted" as "uncommitted" | "base" | "all",
    files: [] as ParsedDiffFile[],
    diffPayloadError: null as Error | null,
    diffTooLarge: false,
    isDiffLoading: false,
    selectUncommitted: vi.fn(),
    selectBase: vi.fn(),
    selectAll: vi.fn(),
  },
  preferences: {
    layout: "unified" as "unified" | "split",
    wrapLines: false,
    hideWhitespace: false,
    inlineDiff: true,
    update: vi.fn(),
  },
  refresh: vi.fn(async () => undefined),
  session: {
    refreshSupported: true,
    fsEntryDuplicateEnabled: false,
    forgeProvidersSupported: false,
    client: null,
  },
}));

const files: ParsedDiffFile[] = [
  {
    path: "src/editor.ts",
    isNew: false,
    isDeleted: false,
    additions: 2,
    deletions: 1,
    hunks: [
      {
        oldStart: 10,
        oldCount: 2,
        newStart: 10,
        newCount: 3,
        lines: [
          { type: "header", content: "@@ -10,2 +10,3 @@" },
          { type: "remove", content: "const oldValue = 1;" },
          { type: "add", content: "const nextValue = 2;" },
          { type: "add", content: "return nextValue;" },
        ],
      },
    ],
  },
  {
    path: "src/new-file.ts",
    isNew: true,
    isDeleted: false,
    additions: 1,
    deletions: 0,
    hunks: [
      {
        oldStart: 0,
        oldCount: 0,
        newStart: 1,
        newCount: 1,
        lines: [{ type: "add", content: "export const created = true;" }],
      },
    ],
  },
];

function t(key: string): string {
  const labels: Record<string, string> = {
    "workspace.git.diff.refresh": "Refresh diff",
    "workspace.git.diff.refreshing": "Refreshing diff",
    "workspace.git.diff.options": "Diff options",
    "workspace.git.diff.collapseAllFiles": "Collapse all files",
    "workspace.git.diff.expandAllFiles": "Expand all files",
    "workspace.git.diff.split": "Side-by-side",
    "workspace.git.diff.hideWhitespace": "Hide whitespace",
    "workspace.git.diff.showWhitespace": "Show whitespace",
    "workspace.git.diff.wrapLongLines": "Wrap long lines",
    "workspace.git.diff.scrollLongLines": "Scroll long lines",
    "workspace.git.diff.inlineDiff": "Inline diff",
    "workspace.git.diff.openDiffTab": "Open diff tab",
    "workspace.git.diff.diffMode": "Diff mode",
    "workspace.git.diff.uncommitted": "Uncommitted",
    "workspace.git.diff.committed": "Committed",
    "workspace.git.diff.all": "All changes",
    "workspace.git.diff.base": "main",
    "workspace.git.diff.switchToSplit": "Switch to side-by-side diff",
    "workspace.git.diff.switchToUnified": "Switch to unified diff",
    "workspace.git.diff.checkingRepository": "Checking repository",
    "workspace.git.diff.notRepository": "Not a Git repository",
    "workspace.git.forgeSetup.generic": "Set up forge",
    "workspace.git.diff.failedRefresh": "Failed to refresh diff",
    "diffViewer.empty": "No changes",
    "workspace.git.diff.seeCommittedChanges": "See committed changes",
    "workspace.git.diff.seeUncommittedChanges": "See uncommitted changes",
    "workspace.fileExplorer.errors.revealFailed": "Reveal failed",
    "workspace.fileActions.confirmRevert.title": "Revert file",
    "workspace.fileActions.confirmRevert.message": "Revert file",
    "workspace.fileActions.confirmRevert.confirm": "Revert",
    "workspace.fileActions.confirmRevert.cancel": "Cancel",
    "workspace.fileActions.confirmRevert.failed": "Revert failed",
    "panels.pullRequest.label": "Pull request",
    "workspace.git.pr.actions.openOn": "Open on GitHub",
  };
  return labels[key] ?? key;
}

vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>();
  return {
    ...actual,
    useTranslation: () => ({ t }),
  };
});
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@/constants/platform", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/constants/platform")>();
  return { ...actual, isWeb: true, isNative: false };
});
vi.mock("@/constants/layout", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/constants/layout")>();
  return { ...actual, useIsCompactFormFactor: () => false };
});
vi.mock("@/review", () => ({
  ReviewCommentSheet: () => null,
  ReviewFeedbackAction: () => null,
}));
vi.mock("lucide-react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("lucide-react-native")>();
  return {
    ...actual,
    AlignJustify: actual.Check,
    Columns2: actual.Check,
    ListChevronsDownUp: actual.Check,
    ListChevronsUpDown: actual.Check,
    Maximize: actual.Check,
    MoreHorizontal: actual.Check,
    Pilcrow: actual.Check,
    RotateCw: actual.Check,
    WrapText: actual.Check,
    ChevronDown: actual.Check,
    ExternalLink: actual.Check,
  };
});
vi.mock("@/git/diff-document", () => {
  const useDiffScrollStateRef = () => ({ current: null });
  function DiffFile({
    file,
    mode,
    collapseState,
  }: {
    file: ParsedDiffFile;
    mode: { onOpenFile?: (path: string) => void; onAddToChat?: (path: string) => void };
    collapseState: { paths: readonly string[]; onChange: (paths: string[]) => void };
  }) {
    const collapsed = collapseState.paths.includes(file.path);
    const openFile = React.useCallback(() => mode.onOpenFile?.(file.path), [file.path, mode]);
    const addToChat = React.useCallback(() => mode.onAddToChat?.(file.path), [file.path, mode]);
    const toggleCollapsed = React.useCallback(() => {
      collapseState.onChange(
        collapsed
          ? collapseState.paths.filter((path) => path !== file.path)
          : [...collapseState.paths, file.path],
      );
    }, [collapsed, collapseState, file.path]);
    const lineNodes = file.hunks.flatMap((hunk) =>
      hunk.lines.map((line) => (
        <div key={`${file.path}-${line.type}-${line.content}`} data-kind={line.type}>
          {line.content}
        </div>
      )),
    );
    return (
      <article data-testid={`diff-file-${file.path}`}>
        <h2>{file.path}</h2>
        <button type="button" onClick={openFile}>
          Open {file.path}
        </button>
        <button type="button" onClick={addToChat}>
          Add {file.path} to chat
        </button>
        <button type="button" onClick={toggleCollapsed}>
          {collapsed ? `Expand ${file.path}` : `Collapse ${file.path}`}
        </button>
        {!collapsed ? lineNodes : null}
      </article>
    );
  }

  return {
    useDiffScrollStateRef,
    DiffDocument: ({
      files: diffFiles,
      mode,
      collapseState,
      displayPreferences,
    }: {
      files: ParsedDiffFile[];
      mode: {
        onOpenFile?: (path: string) => void;
        onAddToChat?: (path: string) => void;
      };
      collapseState: { paths: readonly string[]; onChange: (paths: string[]) => void };
      displayPreferences: { layout: string; wrapLines: boolean };
    }) => (
      <section data-testid="diff-document" data-layout={displayPreferences.layout}>
        <p data-testid="diff-preferences">
          {displayPreferences.wrapLines ? "wrapped" : "scrolling"}
        </p>
        {diffFiles.map((file) => (
          <DiffFile key={file.path} file={file} mode={mode} collapseState={collapseState} />
        ))}
      </section>
    ),
  };
});
vi.mock("@/git/changed-files-tree", () => {
  function TreeFileButton({
    file,
    onSelectFile,
  }: {
    file: ParsedDiffFile;
    onSelectFile: (path: string) => void;
  }) {
    const selectFile = React.useCallback(() => onSelectFile(file.path), [file.path, onSelectFile]);
    return (
      <button type="button" onClick={selectFile}>
        Select {file.path}
      </button>
    );
  }

  return {
    ChangedFilesTree: ({
      files: treeFiles,
      onSelectFile,
    }: {
      files: ParsedDiffFile[];
      onSelectFile: (path: string) => void;
    }) => (
      <nav data-testid="changes-file-tree">
        {treeFiles.map((file) => (
          <TreeFileButton key={file.path} file={file} onSelectFile={onSelectFile} />
        ))}
      </nav>
    ),
  };
});
vi.mock("@/git/jump-to-file", () => ({ JUMP_TO_FILE_CLEARANCE: 0, JumpToFile: () => null }));
vi.mock("@/git/commits-section/commits-section", () => ({ CommitsSection: () => null }));
vi.mock("@/components/branch-switcher", () => ({ BranchSwitcher: () => null }));
vi.mock("@/git/actions-split-button", () => ({ GitActionsSplitButton: () => null }));
vi.mock("@/git/pull-request-state-icon", () => ({ PullRequestStateIcon: () => null }));
vi.mock("@/git/diff-too-large-state", () => ({
  DiffTooLargeState: () => <p>Diff is too large</p>,
}));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: { codeFontSize: 13, pullRequestOpenLocation: "focused" } }),
}));
vi.mock("@/hooks/use-changes-preferences", () => ({
  useChangesPreferences: () => ({
    preferences: state.preferences,
    updatePreferences: state.preferences.update,
  }),
}));
vi.mock("@/hooks/use-file-download", () => ({ useFileDownload: () => vi.fn() }));
vi.mock("@/hooks/use-is-local-daemon", () => ({ useIsLocalDaemon: () => false }));
vi.mock("@/git/use-working-diff", () => ({
  useWorkingDiff: () => ({
    ...state.diff,
    treeFiles: state.diff.files,
    reviewActions: { sheetEditor: null, onChangeEditorBody: vi.fn() },
    reviewAttachment: null,
    reviewFeedback: { model: null, state: "idle", clearance: 0 },
  }),
  usePublishWorkingDiffAttachment: () => undefined,
}));
vi.mock("@/git/use-pr-status-query", () => ({
  selectPrHintFromStatus: () => null,
  useCheckoutPrStatusQuery: () => ({
    status: null,
    githubFeaturesEnabled: false,
    forge: "github",
    authState: "authenticated",
    payloadError: null,
  }),
}));
vi.mock("@/workspace/desktop-open-targets", () => ({
  openDesktopTarget: vi.fn(),
  useDesktopOpenTargets: () => ({ targets: [] }),
}));
vi.mock("@/workspace-tabs/open-supporting-view", () => ({ openWorkspacePullRequest: vi.fn() }));
vi.mock("@/stores/workspace-layout-store", () => ({
  FOCUSED_PANE_PLACEMENT: "focused",
  useWorkspaceLayoutStore: () => ({ openTab: vi.fn() }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: Object.assign(
    (selector: (value: { sessions: Record<string, unknown> }) => unknown) =>
      selector({
        sessions: {
          host: {
            serverInfo: {
              features: {
                checkoutRefresh: state.session.refreshSupported,
                fsEntryDuplicate: state.session.fsEntryDuplicateEnabled,
                forgeProviders: state.session.forgeProvidersSupported,
              },
            },
            client: state.session.client,
          },
        },
      }),
    { getState: () => ({ sessions: {} }) },
  ),
}));
vi.mock("@/git/actions-store", () => ({
  useCheckoutGitActionsStore: (
    selector: (value: {
      discardChanges: () => Promise<void>;
      refresh: typeof state.refresh;
      getStatus: () => string;
    }) => unknown,
  ) =>
    selector({
      discardChanges: async () => undefined,
      refresh: state.refresh,
      getStatus: () => "idle",
    }),
}));
vi.mock("@/git/use-actions", () => ({
  useGitActions: () => ({ gitActions: null, branchLabel: "feature/review" }),
}));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ show: vi.fn(), error: vi.fn() }),
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: async () => true }));
vi.mock("@/utils/clipboard", () => ({ copyToClipboard: vi.fn(async () => undefined) }));
vi.mock("@/components/ui/floating-action-button", () => ({ floatingActionsClearance: () => 0 }));
vi.mock("@/components/ui/loading-spinner", () => ({ LoadingSpinner: () => <span>Loading</span> }));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    testID,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/pane-content-toolbar", () => ({
  PaneContentToolbar: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  ToolbarControls: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  ToolbarButton: ({
    children,
    label,
    onPress,
    testID,
    disabled,
  }: {
    children?: ReactNode;
    label: string;
    onPress?: () => void;
    testID?: string;
    disabled?: boolean;
  }) => (
    <button
      type="button"
      aria-label={label}
      data-testid={testID}
      disabled={disabled}
      onClick={onPress}
    >
      {children}
    </button>
  ),
  paneContentToolbarIconSize: () => 14,
  paneContentToolbarTrailingPadding: () => 0,
}));
vi.mock("@/components/ui/toolbar-label-trigger", () => ({
  ToolbarLabelTriggerIcon: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  isToolbarLabelTriggerHighlighted: () => false,
  toolbarLabelTriggerTextStyle: () => undefined,
  toolbarLabelTriggerStyle: undefined,
}));
vi.mock("@/components/ui/icon-button-chrome", () => ({
  iconButtonChromeHang: () => 0,
  mutedIconColorMapping: (theme: { colors: { foregroundMuted: string } }) => ({
    color: theme.colors.foregroundMuted,
  }),
  extraMutedIconColorMapping: (theme: { colors: { foregroundExtraMuted: string } }) => ({
    color: theme.colors.foregroundExtraMuted,
  }),
  iconButtonChromeFrameStyle: () => ({}),
  iconButtonChromeStyle: () => ({}),
  IconButtonChrome: () => <button type="button" />,
}));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  TooltipTrigger: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  TooltipContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({
    children,
    testID,
    accessibilityLabel,
  }: {
    children?:
      | ReactNode
      | ((value: { hovered: boolean; pressed: boolean; open: boolean }) => ReactNode);
    testID?: string;
    accessibilityLabel?: string;
  }) => (
    <button type="button" data-testid={testID} aria-label={accessibilityLabel}>
      {typeof children === "function"
        ? children({ hovered: false, pressed: false, open: false })
        : children}
    </button>
  ),
  DropdownMenuContent: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  DropdownMenuItem: ({
    children,
    onSelect,
    testID,
  }: {
    children?: ReactNode;
    onSelect?: () => void;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onSelect}>
      {children}
    </button>
  ),
  DropdownMenuSeparator: () => <hr />,
}));
vi.mock("@/workspace-tabs/model", () => ({
  buildWorkspaceTabPersistenceKey: () => "host:/workspace",
}));
vi.mock("@/git/action-icons", () => ({ GIT_ACTION_ICONS: {} }));
vi.mock("@/git/forge", () => ({
  buildForgeSignInCommand: () => "forge login",
  getForgePresentation: () => ({ brandLabel: "GitHub", numberPrefix: "#", signInCli: "gh" }),
}));
vi.mock("@getpaseo/protocol/git-remote", () => ({
  parseGitRemoteLocation: () => ({ host: "github.com" }),
}));

function resetFixtures(): void {
  state.diff.status = {
    isGit: true,
    isDirty: true,
    currentBranch: "feature/review",
    baseRef: "refs/remotes/origin/main",
    aheadBehind: { ahead: 2, behind: 0 },
  };
  state.diff.isStatusLoading = false;
  state.diff.isGit = true;
  state.diff.notGit = false;
  state.diff.statusErrorMessage = null;
  state.diff.baseRef = "refs/remotes/origin/main";
  state.diff.currentBranchName = "feature/review";
  state.diff.diffMode = "uncommitted";
  state.diff.files = files;
  state.diff.diffPayloadError = null;
  state.diff.diffTooLarge = false;
  state.diff.isDiffLoading = false;
  state.preferences.layout = "unified";
  state.preferences.wrapLines = false;
  state.preferences.hideWhitespace = false;
  state.preferences.inlineDiff = true;
  state.session.refreshSupported = true;
  state.refresh.mockClear();
  state.preferences.update.mockClear();
  state.diff.selectUncommitted.mockClear();
  state.diff.selectBase.mockClear();
  state.diff.selectAll.mockClear();
}

interface SurfaceState {
  treeVisible: boolean;
  collapsedFilePaths: string[];
  collapsedFolderPaths: string[];
  treeWidth: number;
  commitsCollapsed: boolean;
}

interface SurfaceStatePatch {
  treeVisible: boolean;
  treeWidth?: number;
  collapsedFilePaths: string[];
  collapsedFolderPaths: string[];
  commitsCollapsed: boolean;
}

function SurfaceHarness({
  presentation = "diff",
}: {
  presentation?: "combined" | "tree" | "diff";
}) {
  const [surfaceState, setSurfaceState] = useState<SurfaceState>({
    treeVisible: true,
    collapsedFilePaths: [] as string[],
    collapsedFolderPaths: [] as string[],
    treeWidth: 240,
    commitsCollapsed: false,
  });
  const onOpenFile = useCallback((path: string) => {
    const output = document.createElement("output");
    output.dataset.openedPath = path;
    output.textContent = `opened:${path}`;
    document.body.append(output);
  }, []);
  const onAddToChat = useCallback((path: string) => {
    const output = document.createElement("output");
    output.dataset.chatPath = path;
    output.textContent = `chat:${path}`;
    document.body.append(output);
  }, []);
  const onSelectDiffFile = useCallback((path: string) => {
    const output = document.createElement("output");
    output.dataset.selectedPath = path;
    output.textContent = `selected:${path}`;
    document.body.append(output);
  }, []);
  const onStateChange = useCallback((next: SurfaceStatePatch) => {
    setSurfaceState((previous) => ({
      ...previous,
      ...next,
      treeWidth: next.treeWidth ?? previous.treeWidth,
    }));
  }, []);

  return (
    <ChangesSurface
      workspace={testWorkspace}
      cwd="/workspace"
      presentation={presentation}
      onOpenFile={onOpenFile}
      onAddToChat={onAddToChat}
      onSelectDiffFile={onSelectDiffFile}
      state={surfaceState}
      onStateChange={onStateChange}
    />
  );
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  resetFixtures();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ChangesSurface diff pane behavior", () => {
  it("renders additions and deletions, selects a file, opens it, and adds it to chat with exact paths", () => {
    render(<SurfaceHarness />);

    const editorFile = screen.getByTestId("diff-file-src/editor.ts");
    expect(within(editorFile).getByText("const oldValue = 1;").getAttribute("data-kind")).toBe(
      "remove",
    );
    expect(within(editorFile).getByText("const nextValue = 2;").getAttribute("data-kind")).toBe(
      "add",
    );
    expect(within(editorFile).getByText("return nextValue;").getAttribute("data-kind")).toBe("add");
    expect(screen.getByTestId("diff-file-src/new-file.ts").textContent).toContain(
      "export const created = true;",
    );

    fireEvent.click(within(editorFile).getByRole("button", { name: "Open src/editor.ts" }));
    fireEvent.click(within(editorFile).getByRole("button", { name: "Add src/editor.ts to chat" }));
    expect(screen.getByText("opened:src/editor.ts").getAttribute("data-opened-path")).toBe(
      "src/editor.ts",
    );
    expect(screen.getByText("chat:src/editor.ts").getAttribute("data-chat-path")).toBe(
      "src/editor.ts",
    );
  });

  it("keeps file collapse state synchronized and exposes collapse-all and expand-all toolbar actions", () => {
    render(<SurfaceHarness presentation="combined" />);

    const editorFile = screen.getByTestId("diff-file-src/editor.ts");
    fireEvent.click(within(editorFile).getByRole("button", { name: "Collapse src/editor.ts" }));
    expect(screen.queryByText("const oldValue = 1;")).toBeNull();
    expect(within(editorFile).getByRole("button", { name: "Expand src/editor.ts" })).not.toBeNull();

    fireEvent.click(screen.getByTestId("changes-options-menu"));
    fireEvent.click(screen.getByTestId("changes-toggle-collapse-all"));
    expect(screen.queryByTestId("diff-file-src/new-file.ts")?.textContent).toContain("new-file.ts");
    expect(screen.queryByText("export const created = true;")).toBeNull();

    fireEvent.click(screen.getByTestId("changes-toggle-collapse-all"));
    expect(screen.getByText("const oldValue = 1;")).not.toBeNull();
    expect(screen.getByText("export const created = true;")).not.toBeNull();
  });

  it("renders a partial-load error, retries through the toolbar, and recovers to the diff", () => {
    state.diff.diffPayloadError = new Error("Diff payload truncated after src/editor.ts");
    render(<SurfaceHarness />);

    expect(screen.getByText("Diff payload truncated after src/editor.ts")).not.toBeNull();
    expect(screen.queryByTestId("diff-document")).toBeNull();

    fireEvent.click(screen.getByTestId("changes-refresh"));
    expect(state.refresh).toHaveBeenCalledTimes(1);
    expect(state.refresh).toHaveBeenCalledWith({ serverId: "host", cwd: "/workspace" });

    state.diff.diffPayloadError = null;
    render(<SurfaceHarness />);
    expect(screen.getByTestId("diff-document")).not.toBeNull();
    expect(screen.getByText("const nextValue = 2;")).not.toBeNull();
  });

  it("dispatches layout, whitespace, wrapping, inline diff, and diff-mode toolbar controls", () => {
    render(<SurfaceHarness presentation="combined" />);

    fireEvent.click(screen.getByTestId("changes-options-menu"));
    fireEvent.click(screen.getByTestId("changes-toggle-layout"));
    fireEvent.click(screen.getByTestId("changes-toggle-whitespace"));
    fireEvent.click(screen.getByTestId("changes-toggle-wrap-lines"));
    fireEvent.click(screen.getByTestId("changes-toggle-inline-diff"));
    expect(state.preferences.update).toHaveBeenNthCalledWith(1, { layout: "split" });
    expect(state.preferences.update).toHaveBeenNthCalledWith(2, { hideWhitespace: true });
    expect(state.preferences.update).toHaveBeenNthCalledWith(3, { wrapLines: true });
    expect(state.preferences.update).toHaveBeenNthCalledWith(4, { inlineDiff: false });

    fireEvent.click(screen.getByTestId("changes-diff-status-trigger"));
    fireEvent.click(screen.getByTestId("changes-diff-mode-all"));
    fireEvent.click(screen.getByTestId("changes-diff-mode-committed"));
    fireEvent.click(screen.getByTestId("changes-diff-mode-uncommitted"));
    expect(state.diff.selectAll).toHaveBeenCalledTimes(1);
    expect(state.diff.selectBase).toHaveBeenCalledTimes(1);
    expect(state.diff.selectUncommitted).toHaveBeenCalledTimes(1);
  });

  it("routes tree selection to the parent instead of opening an inline focus request", () => {
    render(<SurfaceHarness presentation="tree" />);

    fireEvent.click(screen.getByRole("button", { name: "Select src/new-file.ts" }));
    expect(screen.getByText("selected:src/new-file.ts").getAttribute("data-selected-path")).toBe(
      "src/new-file.ts",
    );
    expect(screen.queryByTestId("diff-document")).toBeNull();
  });
});
