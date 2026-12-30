import { describe, expect, it, vi } from "vitest";
import type { ToastApi } from "@/components/toast-host";
import type { CheckoutStatusPayload } from "@/git/checkout-status-cache";
import type { WorkspaceArchiveBatchResult } from "@/workspace/archive-undo";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import {
  archiveSelectedWorkspaces,
  type BulkArchiveClient,
  type BulkArchiveWorkspacesDeps,
} from "./archive-selected";

function entry(serverId: string, workspaceId: string): SidebarWorkspaceEntry {
  return {
    workspaceKey: `${serverId}:${workspaceId}`,
    serverId,
    workspaceId,
    projectViewKey: "project",
    projectName: "Project",
    projectRootPath: "/repo/project",
    workspaceDirectory: `/repo/project/${workspaceId}`,
    workspaceDirectoryLabel: workspaceId,
    projectKind: "git",
    workspaceKind: "worktree",
    name: workspaceId,
    title: null,
    pinnedAt: null,
    labels: [],
    currentBranch: null,
    statusBucket: "done",
    statusEnteredAt: null,
    waitingOn: 0,
    heartbeatCount: 0,
    createdAt: null,
    lastUserMessageAt: null,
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
}

function toast(): { api: ToastApi; errors: string[] } {
  const errors: string[] = [];
  return {
    api: { show: () => () => {}, copied: () => {}, error: (message) => errors.push(message) },
    errors,
  };
}

function checkoutStatus(): CheckoutStatusPayload {
  return {
    cwd: "/repo/project",
    error: null,
    requestId: "checkout-status",
    baseRefExact: null,
    comparisonBaseRef: null,
    defaultBaseRef: "refs/remotes/origin/main",
    baseRefBranch: { branch: "main", remote: "origin", isCurrent: true },
    upstreamRef: "refs/remotes/origin/main",
    upstreamState: "tracked",
    pullRemote: "origin",
    pushRemote: "origin",
    firstPushRemote: "origin",
    worktreeRelativeCwd: "",
    mainRepoRoot: null,
    isGit: true,
    isPaseoOwnedWorktree: false,
    repoRoot: "/repo/project",
    currentBranch: "main",
    isDirty: false,
    baseRef: "origin/main",
    aheadBehind: { ahead: 0, behind: 0 },
    aheadOfOrigin: 0,
    behindOfOrigin: 0,
    hasRemote: true,
    remoteUrl: "git@github.com:acme/project.git",
  };
}

function emptyBatch(): WorkspaceArchiveBatchResult {
  return { failures: [], showPartialFailure: () => false, archiveMore: async () => emptyBatch() };
}

function client(): BulkArchiveClient {
  return {
    archiveWorkspace: async () => ({ error: null }),
    undoWorkspaceArchive: async () => {},
    inspectWorkspaceArchive: async (workspaceIds) => ({
      requestId: "inspect",
      error: null,
      results: workspaceIds.map((workspaceId) => ({
        workspaceId,
        warnings: [
          {
            code: "worktree.uncommitted_changes",
            params: { files: 1, additions: 0, deletions: 0 },
            message: "dirty",
          },
        ],
        error: null,
      })),
    }),
    getCheckoutStatus: async () => checkoutStatus(),
  };
}

function deps(overrides: Partial<BulkArchiveWorkspacesDeps> = {}): BulkArchiveWorkspacesDeps {
  return {
    getClient: () => client(),
    supportsUndo: () => true,
    supportsArchiveWarnings: () => true,
    readWorktreeRisk: async () => ({ isDirty: false, aheadOfOrigin: 0 }),
    confirmArchiveWarnings: async () => true,
    archiveWithUndo: async () => emptyBatch(),
    archiveWithoutUndo: async () => ({ status: "archived", directoryLeftBehind: null }),
    hasActiveUndo: () => false,
    purgeWorkspaceState: vi.fn(),
    redirectActiveWorkspace: vi.fn(),
    ...overrides,
  };
}

describe("selected workspace archive recovery", () => {
  it("isolates an unavailable host before archiving any selected workspace", async () => {
    const messages = toast();
    const archiveWithUndo = vi.fn();
    const result = await archiveSelectedWorkspaces({
      workspaces: [entry("host-a", "one"), entry("host-b", "two")],
      toast: messages.api,
      onArchiveStarted: vi.fn(),
      deps: deps({
        getClient: (serverId) => (serverId === "host-a" ? client() : null),
        archiveWithUndo,
      }),
    });
    expect(result).toBe(false);
    expect(archiveWithUndo).not.toHaveBeenCalled();
    expect(messages.errors).toEqual(["Host is not connected"]);
  });

  it("does not archive when archive warnings are cancelled", async () => {
    const messages = toast();
    const archiveWithUndo = vi.fn();
    const result = await archiveSelectedWorkspaces({
      workspaces: [entry("host-a", "one")],
      toast: messages.api,
      onArchiveStarted: vi.fn(),
      deps: deps({
        supportsArchiveWarnings: () => true,
        readWorktreeRisk: async () => ({ isDirty: true, aheadOfOrigin: 0 }),
        confirmArchiveWarnings: async () => false,
        archiveWithUndo,
      }),
    });
    expect(result).toBe(false);
    expect(archiveWithUndo).not.toHaveBeenCalled();
    expect(messages.errors).toEqual([]);
  });

  it("reports a partial batch failure while keeping the successful host result intact", async () => {
    const messages = toast();
    const onStarted = vi.fn();
    const archiveWithUndo = vi.fn<BulkArchiveWorkspacesDeps["archiveWithUndo"]>(async () => ({
      failures: [
        { workspace: { serverId: "host-b", workspaceId: "two" }, error: new Error("offline") },
      ],
      showPartialFailure: () => false,
      archiveMore: async () => emptyBatch(),
    }));
    const result = await archiveSelectedWorkspaces({
      workspaces: [entry("host-a", "one"), entry("host-b", "two")],
      toast: messages.api,
      onArchiveStarted: onStarted,
      deps: deps({ archiveWithUndo }),
    });
    expect(result).toBe(false);
    expect(onStarted).toHaveBeenCalledOnce();
    expect(archiveWithUndo).toHaveBeenCalledOnce();
    expect(messages.errors).toEqual(["offline"]);
  });
});
