import { describe, expect, test } from "vitest";

import type { CheckoutSnapshotFacts } from "./checkout-git.js";
import {
  getCheckoutIdentity,
  getCheckoutStatus,
  resolveWorktreeRelativeCwd,
} from "./checkout-git.js";
import type { RunGitCommand } from "./run-git-command.js";

const cwd = "/memory/checkout-wave255";

function notGitRun(): RunGitCommand {
  return async () => {
    throw new Error("fatal: not a git repository");
  };
}

function gitFacts(
  overrides: Partial<Extract<CheckoutSnapshotFacts, { isGit: true }>> = {},
): Extract<CheckoutSnapshotFacts, { isGit: true }> {
  return {
    isGit: true,
    worktreeRoot: cwd,
    currentBranch: "feature/wave255",
    headSha: "sha-255",
    remoteUrl: "https://github.com/acme/repo.git",
    absoluteGitDir: `${cwd}/.git`,
    gitCommonDir: `${cwd}/.git`,
    paseoWorktree: { isPaseoOwnedWorktree: false },
    storedBaseRef: null,
    resolvedBaseRef: null,
    defaultBaseRef: null,
    baseRefBranch: null,
    mainRepoRoot: null,
    comparisonBaseRef: null,
    branchRemoteName: null,
    branchMergeRef: null,
    upstreamStatus: { state: "none" },
    pushTarget: null,
    pullRequestLookupTarget: null,
    worktreeStatus: { isDirty: true, hasUntracked: true, headOid: "sha-255" },
    ...overrides,
  };
}

describe("checkout-git upstream AU Wave255", () => {
  test("resolves relative checkout paths and rejects paths outside the worktree", async () => {
    await expect(resolveWorktreeRelativeCwd({ worktreeRoot: cwd, cwd })).resolves.toBe("");
    await expect(
      resolveWorktreeRelativeCwd({ worktreeRoot: cwd, cwd: `${cwd}/packages/app` }),
    ).resolves.toBe("packages/app");
    await expect(
      resolveWorktreeRelativeCwd({ worktreeRoot: cwd, cwd: "/memory/other" }),
    ).resolves.toBeNull();
  });

  test("returns non-Git identity after repository discovery failure", async () => {
    await expect(getCheckoutIdentity(cwd, { runGitCommand: notGitRun() })).resolves.toEqual({
      isGit: false,
    });
  });

  test("projects a Git status from supplied facts without scanning the working tree", async () => {
    await expect(
      getCheckoutStatus(cwd, {
        facts: gitFacts(),
        runGitCommand: notGitRun(),
      }),
    ).resolves.toEqual({
      isGit: true,
      repoRoot: cwd,
      mainRepoRoot: null,
      worktreeRelativeCwd: "",
      currentBranch: "feature/wave255",
      isDirty: true,
      baseRef: null,
      baseRefExact: null,
      comparisonBaseRef: null,
      defaultBaseRef: null,
      baseRefBranch: null,
      aheadBehind: null,
      upstreamRef: null,
      aheadOfOrigin: null,
      behindOfOrigin: null,
      upstreamState: "none",
      hasRemote: true,
      pullRemote: null,
      pushRemote: null,
      firstPushRemote: null,
      remoteUrl: "https://github.com/acme/repo.git",
      isPaseoOwnedWorktree: false,
    });
  });

  test("reports a local checkout without an origin as cleanly untracked", async () => {
    await expect(
      getCheckoutStatus(cwd, {
        facts: gitFacts({
          remoteUrl: null,
          worktreeStatus: { isDirty: false, hasUntracked: false, headOid: "sha-255" },
        }),
        runGitCommand: notGitRun(),
      }),
    ).resolves.toMatchObject({
      isGit: true,
      remoteUrl: null,
      hasRemote: false,
      upstreamState: "none",
      aheadOfOrigin: null,
      behindOfOrigin: null,
      isDirty: false,
    });
  });

  test("recovers after an exceptional base-status read on the next clean facts", async () => {
    const failingRun: RunGitCommand = async () => {
      throw new Error("comparison status failed");
    };
    await expect(
      getCheckoutStatus(cwd, {
        facts: gitFacts({ resolvedBaseRef: "refs/heads/main" }),
        runGitCommand: failingRun,
      }),
    ).resolves.toMatchObject({ isGit: true, baseRef: "main", isDirty: true });

    await expect(
      getCheckoutStatus(cwd, {
        facts: gitFacts({ resolvedBaseRef: null }),
        runGitCommand: notGitRun(),
      }),
    ).resolves.toMatchObject({ isGit: true, baseRef: null, isDirty: true });
  });
});
