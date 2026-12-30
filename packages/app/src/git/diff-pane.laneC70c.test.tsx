/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import { DiffLayoutToggle, DiffModeMenu, resolveDiffLayout } from "./diff-pane";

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
    FileWarning: actual.Check,
  };
});
vi.mock("@/git/diff-document", () => ({ DiffDocument: () => null }));
vi.mock("@/git/changed-files-tree", () => ({ ChangedFilesTree: () => null }));
vi.mock("@/git/jump-to-file", () => ({ JUMP_TO_FILE_CLEARANCE: 0, JumpToFile: () => null }));
vi.mock("@/git/forges/view", () => ({ CLIENT_FORGE_VIEW_MODULES: [] }));
vi.mock("@/git/check-presentation.view", () => ({ CheckPresentationIcon: () => null }));
vi.mock("@/git/commits-section/commits-section", () => ({ CommitsSection: () => null }));
vi.mock("@/git/actions-split-button", () => ({ GitActionsSplitButton: () => null }));
vi.mock("@/components/branch-switcher", () => ({ BranchSwitcher: () => null }));
vi.mock("@/components/tree-rail", () => ({
  TreeRail: ({ children }: { children?: React.ReactNode }) => children,
}));
vi.mock("@/components/tree-rail-toggle", () => ({ TreeRailToggle: () => null }));
vi.mock("@/hooks/use-settings", () => ({ useAppSettings: () => ({}) }));
vi.mock("@/hooks/use-changes-preferences", () => ({ useChangesPreferences: () => ({}) }));
vi.mock("@/hooks/use-file-download", () => ({ useFileDownload: () => vi.fn() }));
vi.mock("@/hooks/use-is-local-daemon", () => ({ useIsLocalDaemon: () => false }));
vi.mock("@/git/use-working-diff", () => ({
  useWorkingDiff: () => ({ files: [], isLoading: false }),
  usePublishWorkingDiffAttachment: () => vi.fn(),
}));
vi.mock("@/workspace/desktop-open-targets", () => ({
  openDesktopTarget: vi.fn(),
  useDesktopOpenTargets: () => [],
}));
vi.mock("@/workspace-tabs/open-supporting-view", () => ({ openWorkspacePullRequest: vi.fn() }));
vi.mock("@/stores/workspace-layout-store", () => ({
  FOCUSED_PANE_PLACEMENT: "focused",
  useWorkspaceLayoutStore: () => ({}),
}));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ show: vi.fn(), error: vi.fn() }),
}));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children),
  TooltipTrigger: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children),
  TooltipContent: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children),
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children),
  DropdownMenuTrigger: ({
    accessibilityLabel,
    children,
    testID,
  }: {
    accessibilityLabel?: string;
    children?:
      | React.ReactNode
      | ((state: { hovered: boolean; pressed: boolean; open: boolean }) => React.ReactNode);
    testID?: string;
  }) =>
    React.createElement(
      "button",
      { type: "button", "aria-label": accessibilityLabel, "data-testid": testID },
      typeof children === "function"
        ? children({ hovered: false, pressed: false, open: false })
        : children,
    ),
  DropdownMenuContent: ({ children, testID }: { children?: React.ReactNode; testID?: string }) =>
    React.createElement("div", { "data-testid": testID }, children),
  DropdownMenuItem: ({
    children,
    description,
    onSelect,
    testID,
  }: {
    children?: React.ReactNode;
    description?: React.ReactNode;
    onSelect?: () => void;
    testID?: string;
  }) =>
    React.createElement(
      "button",
      { type: "button", "data-testid": testID, onClick: onSelect },
      React.createElement("span", null, children),
      description ? React.createElement("span", null, description) : null,
    ),
  DropdownMenuSeparator: () => React.createElement("hr"),
}));

void testI18n;

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("diff pane controls", () => {
  it("falls back to unified layout when split layout is unavailable", () => {
    expect(resolveDiffLayout("split", false)).toBe("unified");
    expect(resolveDiffLayout("unified", false)).toBe("unified");
    expect(resolveDiffLayout("split", true)).toBe("split");
  });

  it("switches the layout through the accessible toolbar control", () => {
    const onToggle = vi.fn();
    render(<DiffLayoutToggle layout="unified" isMobile={false} onToggle={onToggle} />);

    const toggle = screen.getByRole("button", { name: "Switch to side-by-side diff" });
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("keeps the selected diff mode visible and dispatches each menu choice", () => {
    const onSelectAll = vi.fn();
    const onSelectUncommitted = vi.fn();
    const onSelectBase = vi.fn();
    render(
      <DiffModeMenu
        diffMode="base"
        committedDescription="origin/main"
        onSelectAll={onSelectAll}
        onSelectUncommitted={onSelectUncommitted}
        onSelectBase={onSelectBase}
      />,
    );

    const modeTrigger = screen.getByTestId("changes-diff-status-trigger");
    expect(modeTrigger.textContent).toContain("Committed");
    const modeMenu = screen.getByTestId("changes-diff-status-menu");
    expect(within(modeMenu).getByText("Committed")).not.toBeNull();
    expect(within(modeMenu).getByText("origin/main")).not.toBeNull();
    fireEvent.click(screen.getByTestId("changes-diff-mode-all"));
    fireEvent.click(screen.getByTestId("changes-diff-mode-uncommitted"));
    fireEvent.click(screen.getByTestId("changes-diff-mode-committed"));

    expect(onSelectAll).toHaveBeenCalledTimes(1);
    expect(onSelectUncommitted).toHaveBeenCalledTimes(1);
    expect(onSelectBase).toHaveBeenCalledTimes(1);
  });
});
