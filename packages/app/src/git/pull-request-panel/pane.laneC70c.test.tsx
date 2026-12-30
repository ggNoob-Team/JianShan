/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import type { PrPaneData } from "./data";
import { PullRequestPane } from "./pane";

const toastState = vi.hoisted(() => ({ error: vi.fn(), show: vi.fn() }));
const openExternalUrl = vi.hoisted(() => vi.fn());
const addWorkspaceAttachment = vi.hoisted(() => vi.fn());
const runRefresh = vi.hoisted(() => vi.fn(async () => undefined));
const sessionState = vi.hoisted(() => ({
  sessions: {
    "server-1": {
      serverInfo: {
        features: {
          checkoutRefresh: true,
          forgeProviders: false,
          forgeCheckDetails: false,
          githubCheckDetails: false,
        },
      },
    },
  },
}));
const gitActionState = vi.hoisted(() => ({
  refresh: runRefresh,
  getStatus: vi.fn(() => "idle"),
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({
    accessibilityLabel,
    children,
    disabled,
    onPress,
    testID,
  }: {
    accessibilityLabel?: string;
    children?: React.ReactNode;
    disabled?: boolean;
    onPress?: () => void;
    testID?: string;
  }) =>
    React.createElement(
      "button",
      {
        type: "button",
        "aria-label": accessibilityLabel,
        "data-testid": testID,
        disabled,
        onClick: onPress,
      },
      children,
    ),
}));
vi.mock("@/components/ui/pane-content-toolbar", () => ({
  PaneContentToolbar: ({ children, testID }: { children?: React.ReactNode; testID?: string }) =>
    React.createElement("div", { "data-testid": testID }, children),
  paneContentToolbarIconSize: () => 14,
  paneContentToolbarIconButtonStyle: () => ({}),
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children),
  DropdownMenuContent: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children),
  DropdownMenuItem: ({
    children,
    onSelect,
  }: {
    children?: React.ReactNode;
    onSelect?: () => void;
  }) => React.createElement("button", { type: "button", onClick: onSelect }, children),
  DropdownMenuTrigger: ({
    accessibilityLabel,
    children,
  }: {
    accessibilityLabel?: string;
    children?:
      | React.ReactNode
      | ((state: { hovered: boolean; pressed: boolean; open: boolean }) => React.ReactNode);
  }) =>
    React.createElement(
      "button",
      { type: "button", "aria-label": accessibilityLabel },
      typeof children === "function"
        ? children({ hovered: false, pressed: false, open: false })
        : children,
    ),
}));
vi.mock("@/components/markdown/renderer", () => ({
  MarkdownRenderer: ({ text }: { text: string }) => React.createElement("span", null, text),
}));
vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeClient: () => null }));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: <T,>(selector: (state: typeof sessionState) => T): T => selector(sessionState),
}));
vi.mock("@/attachments/workspace-attachments-store", () => ({
  useWorkspaceAttachmentsStore: <T,>(
    selector: (state: { addWorkspaceAttachment: typeof addWorkspaceAttachment }) => T,
  ): T => selector({ addWorkspaceAttachment }),
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => toastState }));
vi.mock("@/git/actions-store", () => ({
  useCheckoutGitActionsStore: <T,>(selector: (state: typeof gitActionState) => T): T =>
    selector(gitActionState),
}));
vi.mock("@/constants/platform", () => ({ isNative: false, isWeb: true }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/git/forges/view", () => ({ CLIENT_FORGE_VIEW_MODULES: [] }));
vi.mock("@/git/check-presentation.view", () => ({
  CheckPresentationIcon: () => React.createElement("span", null),
}));
vi.mock("./checks-ring", () => ({ ChecksRing: () => null }));
vi.mock("@/git/pull-request-panel/checks-ring", () => ({ ChecksRing: () => null }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl }));
vi.mock("@/utils/rich-clipboard-default-environment", () => ({
  getDefaultMarkdownClipboardEnvironment: () => ({}),
}));
vi.mock("@/utils/rich-clipboard", () => ({
  writeMarkdownToRichClipboard: vi.fn(async () => undefined),
}));

void testI18n;

beforeEach(() => {
  toastState.error.mockReset();
  toastState.show.mockReset();
  openExternalUrl.mockReset();
  addWorkspaceAttachment.mockReset();
  runRefresh.mockReset();
  runRefresh.mockResolvedValue(undefined);
  gitActionState.getStatus.mockReset();
  gitActionState.getStatus.mockReturnValue("idle");
  vi.stubGlobal("React", React);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const data: PrPaneData = {
  provider: { id: "github", label: "GitHub" },
  forge: "github",
  number: 42,
  repoOwner: "acme",
  repoName: "parser",
  title: "Improve parser diagnostics",
  state: "open",
  url: "https://github.com/acme/parser/pull/42",
  reviewDecision: "approved",
  awaitingReviewers: [],
  checks: [],
  activity: [
    {
      provider: "github",
      id: "comment-1",
      kind: "comment",
      author: "Ada",
      avatarColor: "#336699",
      body: "Please keep the diagnostic stable.",
      age: "2m ago",
      url: "https://github.com/acme/parser/pull/42#issuecomment-1",
    },
  ],
};

describe("pull request pane interactions", () => {
  it("renders PR identity and activity, then collapses and reopens the activity section", () => {
    render(
      <PullRequestPane
        serverId="server-1"
        cwd="/repo/worktree"
        data={data}
        activityLoading={false}
        workspaceAttachmentScopeKey="workspace-1"
      />,
    );

    expect(screen.getByTestId("pr-pane-title").textContent).toContain("Improve parser diagnostics");
    expect(screen.getByTestId("pr-pane-state").textContent).toBe("Open");
    expect(screen.getByText("Please keep the diagnostic stable.")).not.toBeNull();
    expect(screen.getByText("Add all to chat")).not.toBeNull();

    fireEvent.click(screen.getByText("Activity"));
    expect(screen.queryByText("Please keep the diagnostic stable.")).toBeNull();
    fireEvent.click(screen.getByText("Activity"));
    expect(screen.getByText("Please keep the diagnostic stable.")).not.toBeNull();
  });

  it("opens the PR, refreshes git state, and attaches visible activity", () => {
    render(
      <PullRequestPane
        serverId="server-1"
        cwd="/repo/worktree"
        data={data}
        activityLoading={false}
        workspaceAttachmentScopeKey="workspace-1"
      />,
    );

    fireEvent.click(screen.getByTestId("pr-pane-view-pr"));
    fireEvent.click(screen.getByRole("button", { name: "Refresh git and GitHub state" }));
    fireEvent.click(screen.getByText("Add all to chat"));

    expect(openExternalUrl).toHaveBeenCalledWith(data.url);
    expect(runRefresh).toHaveBeenCalledWith({ serverId: "server-1", cwd: "/repo/worktree" });
    expect(addWorkspaceAttachment).toHaveBeenCalledTimes(1);
    expect(addWorkspaceAttachment).toHaveBeenCalledWith(
      expect.objectContaining({ scopeKey: "workspace-1" }),
    );
    expect(toastState.error).not.toHaveBeenCalled();
  });
});
