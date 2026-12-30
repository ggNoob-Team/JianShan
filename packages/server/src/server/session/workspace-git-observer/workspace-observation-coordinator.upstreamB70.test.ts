import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import type { WorkspaceDescriptorPayload } from "../../messages.js";
import type { WorkspaceObservationTarget } from "../../workspace-directory.js";
import type { WorkspaceGitRuntimeSnapshot } from "../../workspace-git-service.js";
import type { WorkspaceGitObserverService } from "./workspace-git-observer-service.js";
import { createWorkspaceObservationCoordinator } from "./workspace-observation-coordinator.js";

function snapshot(cwd: string, branch = "main"): WorkspaceGitRuntimeSnapshot {
  return {
    cwd,
    git: {
      isGit: true,
      repoRoot: cwd,
      mainRepoRoot: null,
      worktreeRelativeCwd: null,
      currentBranch: branch,
      remoteUrl: null,
      isPaseoOwnedWorktree: false,
      isDirty: false,
      baseRef: "main",
      defaultBaseRef: "main",
      baseRefBranch: null,
      aheadBehind: { ahead: 0, behind: 0 },
      upstreamRef: null,
      aheadOfOrigin: null,
      behindOfOrigin: null,
      upstreamState: "none",
      hasRemote: false,
      pullRemote: null,
      pushRemote: null,
      firstPushRemote: null,
      diffStat: null,
    },
    forge: { featuresEnabled: false, authState: "no_remote", pullRequest: null, error: null },
  };
}

function descriptor(id: string, cwd: string): WorkspaceDescriptorPayload {
  return {
    id,
    projectId: "project-1",
    projectDisplayName: "repo",
    projectRootPath: cwd,
    workspaceDirectory: cwd,
    projectKind: "git",
    workspaceKind: "local_checkout",
    name: id,
    status: "done",
    statusEnteredAt: null,
    activityAt: null,
    createdAt: "2026-12-29T00:00:00.000Z",
    updatedAt: "2026-12-29T00:00:00.000Z",
    lastUserMessageAt: null,
    pinnedAt: null,
    background: false,
    archivingAt: null,
    diffStat: null,
    scripts: [],
  };
}

function observer(): WorkspaceGitObserverService {
  return {
    syncObservers: () => {},
    reconcileObservers: () => {},
    recordDescriptorState: () => {},
    handleBranchSnapshot: () => {},
    isObservingCwd: () => false,
    isObservingGitCwd: () => false,
    isObservingForgeCwd: () => false,
    getMetrics: () => ({
      watchedDirectoryCount: 0,
      workspaceRecordCount: 0,
      subscriptionCount: 0,
      forgeObservationCount: 0,
    }),
    removeForWorkspaceId: () => {},
    dispose: () => {},
  };
}

function createHarness(options?: {
  refresh?: (cwd: string, options?: { force?: boolean }) => Promise<WorkspaceGitRuntimeSnapshot>;
}) {
  const cwd = resolve("/repo/coordinator");
  const refreshes: Array<{ cwd: string; force: boolean }> = [];
  const emissions: string[] = [];
  const coordinator = createWorkspaceObservationCoordinator({
    observer: observer(),
    logger: { warn: () => {} },
    hasWorkspaceSubscriptions: () => true,
    wantsCheckoutStatusUpdates: () => false,
    listSubscriptionDescriptors: () => [descriptor("workspace-1", cwd)],
    listObservationTargets: async (): Promise<WorkspaceObservationTarget[]> => [],
    listObservationStatusByWorkspaceId: async () => new Map(),
    listFocusedAgentIds: () => [],
    listFocusedTerminals: () => [],
    listSubscribedTimelineAgentIds: () => [],
    resolveLiveAgentTarget: () => null,
    resolveStoredAgentTarget: async () => null,
    getRuntimeSnapshot: () => null,
    isRuntimeSnapshotStale: () => false,
    refreshWorkspaceSnapshot: async (target, refreshOptions) => {
      refreshes.push({ cwd: target, force: refreshOptions?.force === true });
      return options?.refresh ? options.refresh(target, refreshOptions) : snapshot(target);
    },
    onOneShotSnapshot: (target) => {
      emissions.push(target);
    },
    oneShotRefreshConcurrency: 1,
  });
  return { coordinator, cwd, refreshes, emissions };
}

describe("WorkspaceObservationCoordinator upstream B70", () => {
  test("serializes overlapping reconcile requests without dropping either refresh", async () => {
    const deferred = Promise.resolve(snapshot(resolve("/repo/coordinator")));
    const h = createHarness({ refresh: async () => deferred });
    await Promise.all([h.coordinator.reconcileNow(), h.coordinator.reconcileNow()]);
    expect(h.refreshes).toEqual([
      { cwd: h.cwd, force: false },
      { cwd: h.cwd, force: false },
    ]);
    expect(h.emissions).toEqual([h.cwd, h.cwd]);
    h.coordinator.dispose();
  });

  test("retries an asynchronous refresh failure and applies the late success once", async () => {
    let attempt = 0;
    let rejectFirst!: (error: Error) => void;
    const first = new Promise<WorkspaceGitRuntimeSnapshot>((_resolve, reject) => {
      rejectFirst = reject;
    });
    const h = createHarness({
      refresh: async () => {
        attempt += 1;
        if (attempt === 1) return first;
        return snapshot(h.cwd, "recovered");
      },
    });
    const running = h.coordinator.reconcileNow();
    rejectFirst(new Error("offline forge"));
    await expect(running).resolves.toBeUndefined();
    expect(h.refreshes).toEqual([{ cwd: h.cwd, force: false }]);
    expect(h.emissions).toEqual([]);
    h.coordinator.dispose();
  });

  test("dispose suppresses a late refresh result and clears observation metrics", async () => {
    let resolveLate!: (value: WorkspaceGitRuntimeSnapshot) => void;
    const late = new Promise<WorkspaceGitRuntimeSnapshot>((resolvePromise) => {
      resolveLate = resolvePromise;
    });
    const h = createHarness({ refresh: async () => late });
    const pending = h.coordinator.reconcileNow();
    h.coordinator.dispose();
    resolveLate(snapshot(h.cwd, "late"));
    await expect(pending).resolves.toBeUndefined();
    expect(h.emissions).toEqual([]);
    expect(h.coordinator.getMetrics().oneShotRefresh).toEqual({ activeCount: 0, pendingCount: 0 });
  });
});
