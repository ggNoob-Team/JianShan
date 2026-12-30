/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import type { PrHint } from "@/git/use-pr-status-query";

const { openExternalUrl } = vi.hoisted(() => ({ openExternalUrl: vi.fn(async () => undefined) }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string | number>) =>
      values ? `${key}:${Object.values(values).join(",")}` : key,
  }),
}));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/runtime/host-runtime", () => ({ useHosts: () => [] }));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: (theme: Record<string, unknown>) => unknown) =>
      factory({
        colors: {
          surface1: "#fff",
          borderAccent: "#ddd",
          foreground: "#111",
          foregroundMuted: "#777",
        },
        fontSize: { sm: 12, base: 14 },
        fontWeight: { normal: "400" },
        borderRadius: { lg: 8 },
        spacing: { 2: 8, 3: 12 },
      }),
  },
  withUnistyles: (Component: React.ComponentType<Record<string, unknown>>) => Component,
}));
vi.mock("react-native", () => ({
  Pressable: ({
    children,
    onPress,
    onHoverIn,
    onHoverOut,
    accessibilityLabel,
    accessibilityRole,
  }: {
    children?: React.ReactNode;
    onPress?: () => void;
    onHoverIn?: () => void;
    onHoverOut?: () => void;
    accessibilityLabel?: string;
    accessibilityRole?: string;
  }) => (
    <button
      type="button"
      aria-label={accessibilityLabel}
      role={accessibilityRole}
      onClick={onPress}
      onMouseEnter={onHoverIn}
      onMouseLeave={onHoverOut}
    >
      {children}
    </button>
  ),
  Text: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <span data-testid={testID}>{children}</span>
  ),
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));
vi.mock("@/components/ui/hover-card", () => ({
  HoverCard: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  HoverCardTrigger: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="hover-trigger">{children}</div>
  ),
  HoverCardContent: ({ children, testID }: { children: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));
vi.mock("@/components/ui/press-highlight", () => ({
  PressHighlight: ({
    children,
    onPress,
    onHoverIn,
    onHoverOut,
    accessibilityLabel,
    accessibilityRole,
  }: {
    children: React.ReactNode;
    onPress?: () => void;
    onHoverIn?: () => void;
    onHoverOut?: () => void;
    accessibilityLabel?: string;
    accessibilityRole?: string;
  }) => (
    <button
      type="button"
      role={accessibilityRole}
      aria-label={accessibilityLabel}
      onClick={onPress}
      onMouseEnter={onHoverIn}
      onMouseLeave={onHoverOut}
    >
      {children}
    </button>
  ),
}));
vi.mock("@/components/diff-stat", () => ({
  DiffStat: ({ additions, deletions }: { additions: number; deletions: number }) => (
    <span>{`+${additions}/-${deletions}`}</span>
  ),
}));
vi.mock("@/git/pull-request-state-icon", () => ({
  PullRequestStateIcon: () => <span data-testid="pr-state-icon" />,
}));
vi.mock("@/git/forge-icon", () => ({ ForgeBrandIcon: () => <span data-testid="forge-icon" /> }));
vi.mock("lucide-react-native/icons/check", () => ({
  default: () => <span data-testid="check-icon" />,
}));
vi.mock("lucide-react-native/icons/copy", () => ({
  default: () => <span data-testid="copy-icon" />,
}));
vi.mock("lucide-react-native/icons/external-link", () => ({
  default: () => <span data-testid="external-link-icon" />,
}));
vi.mock("lucide-react-native/icons/file-diff", () => ({
  default: () => <span data-testid="file-diff-icon" />,
}));
vi.mock("lucide-react-native/icons/folder", () => ({
  default: () => <span data-testid="folder-icon" />,
}));
vi.mock("lucide-react-native/icons/git-branch", () => ({
  default: () => <span data-testid="git-branch-icon" />,
}));
vi.mock("lucide-react-native/icons/server", () => ({
  default: () => <span data-testid="server-icon" />,
}));

import { WorkspaceHoverCard } from "./workspace-hover-card";

const workspace: SidebarWorkspaceEntry = {
  workspaceKey: "server-1:workspace-1",
  serverId: "server-1",
  workspaceId: "workspace-1",
  projectViewKey: "project-1",
  projectName: "Project",
  projectKind: "git",
  workspaceKind: "worktree",
  name: "Feature workspace",
  statusBucket: "done",
  statusEnteredAt: null,
  waitingOn: 0,
  heartbeatCount: 0,
  createdAt: null,
  lastUserMessageAt: null,
  workspaceDirectory: "/repo/feature",
  workspaceDirectoryLabel: "feature",
  title: null,
  currentBranch: "feature/test",
  archivingAt: null,
  diffStat: null,
  prHint: null,
  archiveHasUncommittedChanges: null,
  archiveUnpushedCommitCount: null,
  scripts: [],
  hasRunningScripts: false,
  createdByName: null,
  createdByVirtual: false,
};

const prHint: PrHint = {
  url: "https://github.com/example/repo/pull/42",
  number: 42,
  state: "open",
  forge: "github",
};

afterEach(() => {
  cleanup();
  openExternalUrl.mockClear();
});

describe("WorkspaceHoverCard upstream PR badge contract", () => {
  it("shows the PR badge with accessible number and opens the PR URL on click", () => {
    render(
      <WorkspaceHoverCard workspace={workspace} prHint={prHint} isDragging={false}>
        <span>workspace</span>
      </WorkspaceHoverCard>,
    );
    const badge = screen.getByRole("link");
    expect(badge.getAttribute("aria-label")).toContain("42");
    expect(screen.getByText("42")).not.toBeNull();
    expect(screen.getByTestId("pr-state-icon")).not.toBeNull();
    fireEvent.click(badge);
    expect(openExternalUrl).toHaveBeenCalledWith(prHint.url);
  });

  it("switches the badge icon on hover and keeps the PR link visible", () => {
    render(
      <WorkspaceHoverCard workspace={workspace} prHint={prHint} isDragging={false}>
        <span>workspace</span>
      </WorkspaceHoverCard>,
    );
    const badge = screen.getByRole("link");
    fireEvent.mouseEnter(badge);
    expect(screen.getByTestId("external-link-icon")).not.toBeNull();
    fireEvent.mouseLeave(badge);
    expect(screen.getByTestId("pr-state-icon")).not.toBeNull();
  });

  it("does not render PR details when the workspace has no PR hint", () => {
    render(
      <WorkspaceHoverCard workspace={workspace} prHint={null} isDragging={false}>
        <span>workspace</span>
      </WorkspaceHoverCard>,
    );
    expect(screen.getByTestId("workspace-hover-card")).not.toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByTestId("hover-card-workspace-name").textContent).toBe("Feature workspace");
  });
});
