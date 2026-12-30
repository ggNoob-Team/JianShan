import { afterEach, describe, expect, test } from "vitest";

import type { ForgeService } from "../services/forge-service.js";
import { createTempDirSync, removeTempDirSync } from "../test-utils/temp-dir.js";
import {
  createWorktreeCore,
  resolveWorktreeRepoRoot,
  type CreateWorktreeCoreDeps,
} from "./worktree-core.js";
import {
  MissingCheckoutTargetError,
  UnsupportedForgeCheckoutTargetError,
} from "./resolve-worktree-creation-intent.js";

interface CoreHarness {
  deps: CreateWorktreeCoreDeps;
  repoRootCalls: string[];
  forgeResolutionCalls: string[];
}

function createOfflineForgeService(): ForgeService {
  return {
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
    getPullRequestHeadRef: async ({ number }) => `feature/change-${number}`,
    getPullRequestCheckoutTarget: async ({ number }) => ({
      number,
      baseRefName: "main",
      headRefName: `feature/change-${number}`,
      headOwnerLogin: null,
      headRepositorySshUrl: null,
      headRepositoryUrl: null,
      isCrossRepository: false,
      headTrust: { trusted: true },
    }),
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
    createPullRequest: async () => ({
      number: 1,
      url: "https://forge.invalid/change-requests/1",
    }),
    mergePullRequest: async () => ({ success: true }),
    enablePullRequestAutoMerge: async () => ({ success: true }),
    disablePullRequestAutoMerge: async () => ({ success: true }),
    isAuthenticated: async () => true,
    invalidate: () => {},
  };
}

function createCoreHarness(repoRoot: string): CoreHarness {
  const repoRootCalls: string[] = [];
  const forgeResolutionCalls: string[] = [];
  return {
    repoRootCalls,
    forgeResolutionCalls,
    deps: {
      github: createOfflineForgeService(),
      workspaceGitService: {
        resolveRepoRoot: async (cwd) => {
          repoRootCalls.push(cwd);
          return repoRoot;
        },
        resolveForge: async (cwd) => {
          forgeResolutionCalls.push(cwd);
          return null;
        },
      },
    },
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

describe("worktree-core public contracts", () => {
  const temporaryDirectories: string[] = [];

  afterEach(() => {
    while (temporaryDirectories.length > 0) {
      const directory = temporaryDirectories.pop();
      if (directory) removeTempDirSync(directory);
    }
  });

  function temporaryDirectory(): string {
    const directory = createTempDirSync("worktree-core-upstream-au-", { cleanup: "manual" });
    temporaryDirectories.push(directory);
    return directory;
  }

  test("resolves the repository root through the workspace Git boundary", async () => {
    const cwd = temporaryDirectory();
    const repoRoot = temporaryDirectory();
    const calls: string[] = [];

    await expect(
      resolveWorktreeRepoRoot(
        { cwd, paseoHome: temporaryDirectory() },
        {
          resolveRepoRoot: async (requestedCwd) => {
            calls.push(requestedCwd);
            return repoRoot;
          },
        },
      ),
    ).resolves.toBe(repoRoot);
    expect(calls).toEqual([cwd]);
  });

  test("rejects repository resolution without a workspace Git service", async () => {
    const failure = await captureFailure(() =>
      resolveWorktreeRepoRoot({ cwd: temporaryDirectory(), paseoHome: temporaryDirectory() }),
    );

    expect(failure).toEqual(new Error("Create worktree requires WorkspaceGitService"));
  });

  test("keeps concurrent repository resolutions isolated by their injected boundary", async () => {
    const firstCwd = temporaryDirectory();
    const firstRoot = temporaryDirectory();
    const secondCwd = temporaryDirectory();
    const secondRoot = temporaryDirectory();
    const firstCalls: string[] = [];
    const secondCalls: string[] = [];

    const [firstResolved, secondResolved] = await Promise.all([
      resolveWorktreeRepoRoot(
        { cwd: firstCwd },
        {
          resolveRepoRoot: async (cwd) => {
            firstCalls.push(cwd);
            return firstRoot;
          },
        },
      ),
      resolveWorktreeRepoRoot(
        { cwd: secondCwd },
        {
          resolveRepoRoot: async (cwd) => {
            secondCalls.push(cwd);
            return secondRoot;
          },
        },
      ),
    ]);

    expect(firstResolved).toBe(firstRoot);
    expect(secondResolved).toBe(secondRoot);
    expect(firstCalls).toEqual([firstCwd]);
    expect(secondCalls).toEqual([secondCwd]);
  });

  test("rejects an invalid worktree slug before resolving forge or starting creation", async () => {
    const repoRoot = temporaryDirectory();
    const harness = createCoreHarness(repoRoot);
    const cwd = temporaryDirectory();
    let managerCalled = false;

    const failure = await captureFailure(() =>
      createWorktreeCore(
        {
          cwd,
          worktreeSlug: "-",
          action: "checkout",
          refName: "main",
          paseoHome: temporaryDirectory(),
        },
        {
          ...harness.deps,
          worktreeManagers: {
            hasWorktreeManager: () => {
              managerCalled = true;
              return true;
            },
            createWorktree: async () => {
              managerCalled = true;
              return null;
            },
            removeWorktree: async () => null,
          },
        },
      ),
    );

    expect(failure).toEqual(new Error("Invalid worktree name: Branch name cannot be empty"));
    expect(managerCalled).toBe(false);
    expect(harness.repoRootCalls).toEqual([cwd]);
    expect(harness.forgeResolutionCalls).toEqual([]);
  });

  test("rejects an empty branch-off base before any project operation", async () => {
    const repoRoot = temporaryDirectory();
    const harness = createCoreHarness(repoRoot);
    const cwd = temporaryDirectory();

    const failure = await captureFailure(() =>
      createWorktreeCore(
        {
          cwd,
          worktreeSlug: "empty-base",
          action: "branch-off",
          baseBranch: "",
          paseoHome: temporaryDirectory(),
        },
        harness.deps,
      ),
    );

    expect(failure).toEqual(new Error("Base branch is required"));
    expect(harness.repoRootCalls).toEqual([cwd]);
    expect(harness.forgeResolutionCalls).toEqual([repoRoot]);
  });

  test("rejects a blank checkout target with the public typed error", async () => {
    const repoRoot = temporaryDirectory();
    const harness = createCoreHarness(repoRoot);

    const failure = await captureFailure(() =>
      createWorktreeCore(
        {
          cwd: temporaryDirectory(),
          action: "checkout",
          refName: "  ",
          paseoHome: temporaryDirectory(),
        },
        harness.deps,
      ),
    );

    expect(failure).toEqual(new MissingCheckoutTargetError());
    expect(failure).toMatchObject({
      code: "missing_checkout_target",
      action: "checkout",
    });
    expect(harness.forgeResolutionCalls).toEqual([repoRoot]);
  });

  test("rejects a non-GitHub checkout source when no forge is resolved", async () => {
    const repoRoot = temporaryDirectory();
    const harness = createCoreHarness(repoRoot);

    const failure = await captureFailure(() =>
      createWorktreeCore(
        {
          cwd: temporaryDirectory(),
          action: "checkout",
          checkoutSource: { kind: "change_request", forge: "gitlab", number: 14 },
          paseoHome: temporaryDirectory(),
        },
        harness.deps,
      ),
    );

    expect(failure).toEqual(new UnsupportedForgeCheckoutTargetError("gitlab"));
    expect(harness.forgeResolutionCalls).toEqual([repoRoot]);
  });
});
