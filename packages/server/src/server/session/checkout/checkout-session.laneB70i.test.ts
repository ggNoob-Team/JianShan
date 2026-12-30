import { createTempDirSync, removeTempDirSync } from "../../../test-utils/temp-dir.js";
import pino from "pino";
import { createGitHubService } from "../../../services/github-service.js";
import { afterEach, describe, expect, test } from "vitest";
import {
  CheckoutSession,
  type CheckoutSessionHost,
  type CheckoutDiffSubscriber,
} from "./checkout-session.js";
import type { SessionOutboundMessage } from "../../messages.js";
import type {
  WorkspaceGitService,
  WorkspaceGitRuntimeSnapshot,
} from "../../workspace-git-service.js";
import type { GitMutationService } from "../git-mutation/git-mutation-service.js";
import type { GitMetadataGenerator } from "./git-metadata-generator.js";
import { SessionDelivery } from "../owned-subscriptions/index.js";

const roots: string[] = [];
const emptyMetrics = {
  workspaceTargetCount: 0,
  forgeListenerCount: 0,
  workspaceListenerCount: 0,
  repositoryTargetCount: 0,
  repositoryWorkspaceLinkCount: 0,
  workingTreeWatchTargetCount: 0,
  workingTreeWatchListenerCount: 0,
  workspaceObservationSetupInFlightCount: 0,
  workingTreeWatchSetupInFlightCount: 0,
  workspaceRefreshInFlightCount: 0,
  workspaceRefreshQueuedCount: 0,
  workspaceRefreshAdmissionActiveCount: 0,
  workspaceRefreshAdmissionPendingCount: 0,
  workspaceObservationSetupAdmissionActiveCount: 0,
  workspaceObservationSetupAdmissionPendingCount: 0,
  fetchInFlightCount: 0,
  snapshotUpdatedListenerCount: 0,
  watcherErrorCallbackCount: 0,
  fileObserver: {
    activeObservationCount: 0,
    nativeHandleCount: 0,
    nativeTrackedFileCount: 0,
    pendingEventCount: 0,
    pendingReconciliationWorkCount: 0,
    pendingClassificationCount: 0,
    reconciliationInFlightCount: 0,
    reconciliationCount: 0,
    scopedReconciliationCount: 0,
    fullReconciliationCount: 0,
    reconciliationFailureCount: 0,
    observerFailureCount: 0,
    directoryLimitFailureCount: 0,
    nativeEventCount: 0,
    nativeChangeEventCount: 0,
    nativeRenameEventCount: 0,
    nativePathlessEventCount: 0,
    nativeClassificationCount: 0,
    nativeShallowScanCount: 0,
    lastReconciliationDurationMs: 0,
    maxReconciliationDurationMs: 0,
  },
};

function createWorkspaceGitService(
  overrides: Partial<WorkspaceGitService> = {},
): WorkspaceGitService {
  const noGit = (cwd: string): WorkspaceGitRuntimeSnapshot => ({
    cwd,
    git: {
      isGit: false,
      worktreeRelativeCwd: null,
      defaultBaseRef: null,
      baseRefBranch: null,
      upstreamState: "none",
      headSha: undefined,
      repoRoot: null,
      mainRepoRoot: null,
      currentBranch: null,
      remoteUrl: null,
      isPaseoOwnedWorktree: false,
      isDirty: null,
      baseRef: null,
      aheadBehind: null,
      upstreamRef: null,
      aheadOfOrigin: null,
      behindOfOrigin: null,
      pullRemote: null,
      pushRemote: null,
      firstPushRemote: null,
      hasRemote: false,
      diffStat: null,
    },
    forge: { featuresEnabled: false, authState: "no_remote", pullRequest: null, error: null },
  });
  const service: WorkspaceGitService = {
    registerWorkspace: () => ({ unsubscribe: () => {} }),
    observeForge: () => ({ unsubscribe: () => {} }),
    onSnapshotUpdated: () => ({ unsubscribe: () => {} }),
    onSnapshotInvalidated: () => ({ unsubscribe: () => {} }),
    getCheckout: async (cwd) => ({
      cwd,
      isGit: false,
      currentBranch: null,
      remoteUrl: null,
      worktreeRoot: null,
      isPaseoOwnedWorktree: false,
      mainRepoRoot: null,
    }),
    getSnapshot: async (cwd) => noGit(cwd),
    getGitSnapshot: async (cwd) => noGit(cwd),
    getCheckoutDiff: async () => ({ diff: "" }),
    validateBranchRef: async () => ({ kind: "not-found" }),
    hasLocalBranch: async () => false,
    suggestBranchesForCwd: async () => [],
    listStashes: async () => [],
    listWorktrees: async () => [],
    invalidateWorktrees: () => {},
    getProjectSlug: async () => "offline",
    resolveForge: async () => null,
    resolveRepoRoot: async (cwd) => cwd,
    resolveRepoRemoteUrl: async () => null,
    refresh: async () => {},
    requestWorkingTreeWatch: async () => ({ repoRoot: null, unsubscribe: () => {} }),
    scheduleRefreshForCwd: async () => {},
    onWorkspaceStateMayHaveChanged: () => {},
    markUnwatchedStateStale: () => {},
    invalidateForge: () => {},
    getMetrics: () => emptyMetrics,
    dispose: async () => {},
    ...overrides,
  };
  return service;
}

afterEach(() => roots.splice(0).forEach((root) => removeTempDirSync(root)));
function session() {
  const emitted: SessionOutboundMessage[] = [];
  const subscribed: string[] = [];
  const unsubscribed: string[] = [];
  const diff: CheckoutDiffSubscriber = {
    readCommitFile: async () => ({
      path: "",
      isNew: false,
      isDeleted: false,
      additions: 0,
      deletions: 0,
      hunks: [],
    }),
    read: async ({ cwd }) => ({ cwd, files: [], error: null }),
    subscribe: async ({ cwd }, listener) => {
      subscribed.push(cwd);
      listener({ cwd, files: [], error: null });
      return {
        initial: { cwd, files: [], error: null },
        unsubscribe: () => unsubscribed.push(cwd),
      };
    },
    scheduleRefreshForCwd: async () => {},
  };
  const host: CheckoutSessionHost = {
    emit: (message) => emitted.push(message),
    emitWorkspaceUpdateForCwd: async () => {},
    handleWorkspaceGitBranchSnapshot: () => {},
    renameCurrentBranch: async () => ({ previousBranch: null, currentBranch: "main" }),
    isWorkspaceObserved: () => true,
    noteWorkspaceDemand: async () => {},
    retainWorkspaceDemand: () => () => {},
  };
  const gitMutation: Pick<GitMutationService, "checkoutExistingBranch" | "notifyGitMutation"> = {
    checkoutExistingBranch: async () => ({ source: "local" }),
    notifyGitMutation: async () => {},
  };
  const metadata: GitMetadataGenerator = {
    generateCommitMessage: async () => "",
    generatePullRequestText: async () => ({ title: "", body: "" }),
  };
  const checkout = new CheckoutSession({
    host,
    gitMutation,
    workspaceGitService: createWorkspaceGitService(),
    github: createGitHubService(),
    checkoutDiffManager: diff,
    gitMetadataGenerator: metadata,
    paseoHome: "/tmp/lane-b70i-home",
    worktreesRoot: undefined,
    logger: pino({ level: "silent" }),
  });
  const delivery = new SessionDelivery((_source, message) => {
    emitted.push(message);
  });
  return { checkout, emitted, subscribed, unsubscribed, delivery };
}

describe("checkout session lane B70i", () => {
  test("buffers a live diff update until bootstrap and releases replacement subscriptions", async () => {
    const { checkout, emitted, subscribed, unsubscribed, delivery } = session();
    const request: Parameters<CheckoutSession["handleSubscribeDiffRequest"]>[0] = {
      type: "subscribe_checkout_diff_request",
      subscriptionId: "diff-1",
      cwd: "/offline/workspace",
      compare: { mode: "uncommitted" },
      requestId: "request-1",
    };
    await delivery.request(undefined, request, () =>
      checkout.handleSubscribeDiffRequest(request, delivery),
    );
    expect(subscribed).toEqual(["/offline/workspace"]);
    expect(emitted).toEqual([
      {
        type: "subscribe_checkout_diff_response",
        payload: {
          subscriptionId: "diff-1",
          cwd: "/offline/workspace",
          files: [],
          error: null,
          requestId: "request-1",
        },
      },
      {
        type: "checkout_diff_update",
        payload: {
          subscriptionId: "diff-1",
          cwd: "/offline/workspace",
          files: [],
          error: null,
        },
      },
    ]);
    const replacement: Parameters<CheckoutSession["handleSubscribeDiffRequest"]>[0] = {
      ...request,
      requestId: "request-2",
    };
    await delivery.request(undefined, replacement, () =>
      checkout.handleSubscribeDiffRequest(replacement, delivery),
    );
    expect(unsubscribed).toEqual(["/offline/workspace"]);
    const unsubscribe: Parameters<CheckoutSession["handleUnsubscribeDiffRequest"]>[0] = {
      type: "unsubscribe_checkout_diff_request",
      subscriptionId: "diff-1",
    };
    await delivery.request(undefined, unsubscribe, () =>
      checkout.handleUnsubscribeDiffRequest(unsubscribe, delivery),
    );
  });

  test("returns a structured refresh failure and does not schedule a diff refresh", async () => {
    const root = createTempDirSync("paseo-checkout-session-b70i-", { cleanup: "manual" });
    roots.push(root);
    const { emitted } = session();
    const failing = createWorkspaceGitService({
      getSnapshot: async () => {
        throw new Error("offline refresh failed");
      },
    });
    const request: Parameters<CheckoutSession["handleRefreshRequest"]>[0] = {
      type: "checkout.refresh.request",
      cwd: root,
      requestId: "refresh-1",
    };
    const replacement = new CheckoutSession({
      host: {
        emit: (message) => emitted.push(message),
        emitWorkspaceUpdateForCwd: async () => {},
        handleWorkspaceGitBranchSnapshot: () => {},
        renameCurrentBranch: async () => ({ previousBranch: null, currentBranch: null }),
        isWorkspaceObserved: () => true,
        noteWorkspaceDemand: async () => {},
        retainWorkspaceDemand: () => () => {},
      },
      gitMutation: {
        checkoutExistingBranch: async () => ({ source: "local" }),
        notifyGitMutation: async () => {},
      },
      workspaceGitService: failing,
      github: createGitHubService(),
      checkoutDiffManager: {
        readCommitFile: async () => ({
          path: "",
          isNew: false,
          isDeleted: false,
          additions: 0,
          deletions: 0,
          hunks: [],
        }),
        read: async ({ cwd }) => ({ cwd, files: [], error: null }),
        subscribe: async () => ({
          initial: { cwd: root, files: [], error: null },
          unsubscribe: () => {},
        }),
        scheduleRefreshForCwd: async () => {},
      },
      gitMetadataGenerator: {
        generateCommitMessage: async () => "",
        generatePullRequestText: async () => ({ title: "", body: "" }),
      },
      paseoHome: "/tmp/lane-b70i-home",
      worktreesRoot: undefined,
      logger: pino({ level: "silent" }),
    });
    await replacement.handleRefreshRequest(request);
    expect(emitted.at(-1)).toEqual({
      type: "checkout.refresh.response",
      payload: {
        cwd: root,
        success: false,
        error: { code: "UNKNOWN", message: "offline refresh failed" },
        requestId: "refresh-1",
      },
    });
  });
});
