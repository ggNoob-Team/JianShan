import { describe, expect, test } from "vitest";

import type { ForgeService, PullRequestCheckoutTarget } from "../services/forge-service.js";
import type { RemoteBranch } from "../utils/worktree-base-ref.js";
import {
  MissingCheckoutTargetError,
  resolveWorktreeCreationIntent,
  type FetchRefInput,
  type ResolveWorktreeCreationIntentDeps,
} from "./resolve-worktree-creation-intent.js";

interface ResolverHarness extends ResolveWorktreeCreationIntentDeps {
  checkoutTargetCalls: Array<{ cwd: string; number: number }>;
  headRefLookups: Array<{ cwd: string; number: number }>;
  defaultBaseRefCalls: string[];
  defaultBranchCalls: string[];
  fetchRefCalls: FetchRefInput[];
  remoteBaseRefCalls: Array<{ cwd: string; branch: RemoteBranch }>;
}

function createCheckoutTarget(number: number): PullRequestCheckoutTarget {
  return {
    number,
    baseRefName: "main",
    headRefName: `feature/change-${number}`,
    headOwnerLogin: null,
    headRepositorySshUrl: null,
    headRepositoryUrl: null,
    isCrossRepository: false,
    headTrust: { trusted: true },
  };
}

function createResolverHarness(
  options: {
    checkoutTarget?: PullRequestCheckoutTarget;
    defaultBaseRef?: string | null;
    defaultBranch?: string | null;
  } = {},
): ResolverHarness {
  const checkoutTargetCalls: Array<{ cwd: string; number: number }> = [];
  const headRefLookups: Array<{ cwd: string; number: number }> = [];
  const defaultBaseRefCalls: string[] = [];
  const defaultBranchCalls: string[] = [];
  const fetchRefCalls: FetchRefInput[] = [];
  const remoteBaseRefCalls: Array<{ cwd: string; branch: RemoteBranch }> = [];
  const checkoutTarget = options.checkoutTarget ?? createCheckoutTarget(42);

  const forgeService: ForgeService = {
    listPullRequests: async () => [],
    listIssues: async () => [],
    getPullRequest: async ({ number }) => ({
      number,
      title: `Change request ${number}`,
      url: `https://forge.invalid/change-requests/${number}`,
      state: "OPEN",
      body: null,
      baseRefName: "main",
      headRefName: `feature/change-${number}`,
      labels: [],
      updatedAt: "2026-01-01T00:00:00.000Z",
    }),
    getPullRequestHeadRef: async ({ cwd, number }) => {
      headRefLookups.push({ cwd, number });
      return `feature/change-${number}`;
    },
    getPullRequestCheckoutTarget: async ({ cwd, number }) => {
      checkoutTargetCalls.push({ cwd, number });
      return { ...checkoutTarget, number };
    },
    getCurrentPullRequestStatus: async () => null,
    getPullRequestTimeline: async ({ prNumber }) => ({
      prNumber,
      repoOwner: "offline",
      repoName: "repo",
      items: [],
      truncated: false,
      error: null,
    }),
    getCheckDetails: async ({ checkRunId }) => ({
      checkRunId: checkRunId ?? 0,
      name: "offline check",
      annotations: [],
      failedJobs: [],
      truncated: false,
    }),
    searchIssuesAndPrs: async () => ({
      items: [],
      featuresEnabled: true,
      authState: "authenticated",
      githubFeaturesEnabled: true,
    }),
    createPullRequest: async () => ({ number: 1, url: "https://forge.invalid/change-requests/1" }),
    mergePullRequest: async () => ({ success: true }),
    enablePullRequestAutoMerge: async () => ({ success: true }),
    disablePullRequestAutoMerge: async () => ({ success: true }),
    isAuthenticated: async () => true,
    invalidate: () => {},
    defaultCheckoutRefs: ({ changeRequestNumber }) => [
      { remoteName: "origin", remoteRef: `refs/pull/${changeRequestNumber}/head` },
    ],
    supportsCrossRepoCheckoutWithoutRefs: true,
  };

  return {
    forge: "github",
    forgeService,
    resolveDefaultBaseRef: async (repoRoot) => {
      defaultBaseRefCalls.push(repoRoot);
      return options.defaultBaseRef ?? "refs/remotes/origin/main";
    },
    resolveDefaultBranch: async (repoRoot) => {
      defaultBranchCalls.push(repoRoot);
      return options.defaultBranch ?? "main";
    },
    fetchRef: async (input) => {
      fetchRefCalls.push(input);
      return "origin";
    },
    resolveRemoteBranchBaseRef: async (cwd, branch) => {
      remoteBaseRefCalls.push({ cwd, branch });
      return `refs/remotes/${branch.remote}/${branch.branch}`;
    },
    checkoutTargetCalls,
    headRefLookups,
    defaultBaseRefCalls,
    defaultBranchCalls,
    fetchRefCalls,
    remoteBaseRefCalls,
  };
}

async function captureFailure(operation: () => Promise<unknown>): Promise<unknown> {
  try {
    await operation();
  } catch (error) {
    return error;
  }
  throw new Error("Expected the operation to fail");
}

describe("resolveWorktreeCreationIntent upstream coverage", () => {
  const repoRoot = "/offline/repo";

  test("uses an explicit ref as a branch-off base when action is omitted", async () => {
    const deps = createResolverHarness();

    await expect(
      resolveWorktreeCreationIntent(
        { refName: "refs/remotes/upstream/release", worktreeSlug: "release-fix" },
        repoRoot,
        deps,
      ),
    ).resolves.toEqual({
      kind: "branch-off",
      baseBranch: "refs/remotes/upstream/release",
      branchName: "release-fix",
    });
    expect(deps.defaultBaseRefCalls).toEqual([]);
    expect(deps.checkoutTargetCalls).toEqual([]);
  });

  test("prefers an explicit branch name over the worktree slug", async () => {
    const deps = createResolverHarness();

    await expect(
      resolveWorktreeCreationIntent(
        {
          action: "branch-off",
          refName: "main",
          branchName: "explicit-branch",
          worktreeSlug: "slug-branch",
        },
        repoRoot,
        deps,
      ),
    ).resolves.toEqual({
      kind: "branch-off",
      baseBranch: "main",
      branchName: "explicit-branch",
    });
    expect(deps.defaultBaseRefCalls).toEqual([]);
  });

  test("fetches a change-request head and selects its serving remote as the base", async () => {
    const deps = createResolverHarness({
      checkoutTarget: {
        ...createCheckoutTarget(42),
        headRefName: "feature/stack",
      },
    });

    await expect(
      resolveWorktreeCreationIntent(
        {
          action: "branch-off",
          checkoutSource: { kind: "change_request", number: 42 },
          branchName: "stacked-work",
        },
        repoRoot,
        deps,
      ),
    ).resolves.toEqual({
      kind: "branch-off",
      baseBranch: "refs/remotes/origin/feature/stack",
      startPoint: "refs/paseo/change-requests/42",
      branchName: "stacked-work",
    });
    expect(deps.fetchRefCalls).toEqual([
      {
        repoRoot,
        sources: [{ remoteName: "origin", remoteRef: "refs/pull/42/head" }],
        destination: "refs/paseo/change-requests/42",
      },
    ]);
    expect(deps.remoteBaseRefCalls).toEqual([
      { cwd: repoRoot, branch: { remote: "origin", branch: "feature/stack" } },
    ]);
    expect(deps.headRefLookups).toEqual([]);
  });

  test("uses checkoutSource instead of the legacy PR number and explicit ref as the head", async () => {
    const deps = createResolverHarness();

    await expect(
      resolveWorktreeCreationIntent(
        {
          action: "checkout",
          refName: "  alternate-head  ",
          checkoutSource: {
            kind: "change_request",
            forge: "github",
            number: 17,
            projectPath: "acme/project",
          },
          githubPrNumber: 99,
        },
        repoRoot,
        deps,
      ),
    ).resolves.toEqual({
      kind: "checkout-change-request",
      forge: "github",
      changeRequestNumber: 17,
      headRef: "alternate-head",
      baseRefName: "main",
      checkoutRefs: [{ remoteName: "origin", remoteRef: "refs/pull/17/head" }],
      trackOriginHead: true,
    });
    expect(deps.checkoutTargetCalls).toEqual([{ cwd: repoRoot, number: 17 }]);
    expect(deps.headRefLookups).toEqual([]);
  });

  test("keeps a supplied blank branch-off base for caller-side validation", async () => {
    const deps = createResolverHarness();

    await expect(
      resolveWorktreeCreationIntent(
        { action: "branch-off", refName: "", worktreeSlug: "blank-base" },
        repoRoot,
        deps,
      ),
    ).resolves.toEqual({
      kind: "branch-off",
      baseBranch: "",
      branchName: "blank-base",
    });
    expect(deps.defaultBaseRefCalls).toEqual([]);
  });

  test("reports a blank checkout ref with its recovery contract", async () => {
    const deps = createResolverHarness();
    const failure = await captureFailure(() =>
      resolveWorktreeCreationIntent({ action: "checkout", refName: "   " }, repoRoot, deps),
    );

    expect(failure).toEqual(new MissingCheckoutTargetError());
    expect(failure).toMatchObject({
      code: "missing_checkout_target",
      action: "checkout",
    });
    expect(deps.checkoutTargetCalls).toEqual([]);
  });

  test("propagates a failed fetch and succeeds on a later retry without stale intent", async () => {
    const deps = createResolverHarness();
    let fetchAttempts = 0;
    deps.fetchRef = async (input) => {
      deps.fetchRefCalls.push(input);
      fetchAttempts += 1;
      if (fetchAttempts === 1) {
        throw new Error("offline fetch failed");
      }
      return "origin";
    };

    const input = {
      action: "branch-off" as const,
      checkoutSource: { kind: "change_request" as const, number: 42 },
      branchName: "retryable",
    };
    const failure = await captureFailure(() =>
      resolveWorktreeCreationIntent(input, repoRoot, deps),
    );
    expect(failure).toEqual(new Error("offline fetch failed"));

    await expect(resolveWorktreeCreationIntent(input, repoRoot, deps)).resolves.toEqual({
      kind: "branch-off",
      baseBranch: "refs/remotes/origin/feature/change-42",
      startPoint: "refs/paseo/change-requests/42",
      branchName: "retryable",
    });
    expect(fetchAttempts).toBe(2);
    expect(deps.fetchRefCalls).toEqual([
      {
        repoRoot,
        sources: [{ remoteName: "origin", remoteRef: "refs/pull/42/head" }],
        destination: "refs/paseo/change-requests/42",
      },
      {
        repoRoot,
        sources: [{ remoteName: "origin", remoteRef: "refs/pull/42/head" }],
        destination: "refs/paseo/change-requests/42",
      },
    ]);
  });
});
