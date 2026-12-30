import { describe, expect, test } from "vitest";

import {
  buildGitPatchArgs,
  configuredUpstreamRef,
  forgeAuthStateFromError,
  getCheckoutSnapshotFacts,
  getCheckoutStatus,
  isDescendantPath,
  isForgeAuthError,
  isPaseoWorktreePath,
  parseWorktreeList,
  projectUpstreamStatus,
} from "./checkout-git.js";
import { ForgeAuthenticationError, ForgeCliMissingError } from "../services/forge-cli-command.js";
import type { RunGitCommand } from "./run-git-command.js";

const CWD = "/offline/checkout-wave223";

function gitFailure(message: string): RunGitCommand {
  return async () => {
    throw new Error(message);
  };
}

describe("checkout-git upstream AU Wave223", () => {
  test("builds stable patch arguments for diff and show requests", () => {
    expect(buildGitPatchArgs("diff", ["HEAD", "--stat"])).toEqual([
      "-c",
      "diff.suppressBlankEmpty=false",
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      "HEAD",
      "--stat",
    ]);
    expect(buildGitPatchArgs("show", ["--format=", "abc123"])).toEqual([
      "-c",
      "diff.suppressBlankEmpty=false",
      "show",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      "--format=",
      "abc123",
    ]);
  });

  test("handles descendant path boundaries, separators, and Windows case folding", () => {
    expect(isDescendantPath("/offline/repo/worktree", "/offline/repo")).toBe(true);
    expect(isDescendantPath("/offline/repository", "/offline/repo")).toBe(false);
    expect(isDescendantPath("/offline/repo", "/offline/repo")).toBe(false);
    expect(isDescendantPath("C:\\Repo\\Worktree", "c:/repo")).toBe(true);
    expect(isPaseoWorktreePath("/offline/.paseo/worktrees/demo")).toBe(true);
    expect(isPaseoWorktreePath("/offline/custom/demo", { worktreesRoot: "/offline/custom" })).toBe(
      true,
    );
    expect(
      isPaseoWorktreePath("/offline/custom-sibling/demo", { worktreesRoot: "/offline/custom" }),
    ).toBe(false);
  });

  test("parses worktree porcelain records and preserves bare markers", () => {
    expect(
      parseWorktreeList(
        [
          "worktree /offline/main",
          "HEAD abc123",
          "branch refs/heads/main",
          "",
          "worktree /offline/bare.git",
          "bare",
          "",
          "worktree /offline/feature",
          "branch refs/heads/feature",
          "unknown ignored-field",
        ].join("\n"),
      ),
    ).toEqual([
      { path: "/offline/main", branchRef: "refs/heads/main" },
      { path: "/offline/bare.git", isBare: true },
      { path: "/offline/feature", branchRef: "refs/heads/feature" },
    ]);
  });

  test("projects tracked, gone, and unconfigured upstream state consistently", () => {
    expect(
      projectUpstreamStatus({
        state: "tracked",
        ref: "refs/remotes/origin/main",
        aheadBehind: { ahead: 2, behind: 1 },
      }),
    ).toEqual({
      upstreamRef: "refs/remotes/origin/main",
      aheadOfOrigin: 2,
      behindOfOrigin: 1,
      upstreamState: "tracked",
    });
    expect(projectUpstreamStatus({ state: "gone", ref: "refs/remotes/origin/old" })).toEqual({
      upstreamRef: null,
      aheadOfOrigin: null,
      behindOfOrigin: null,
      upstreamState: "gone",
    });
    expect(projectUpstreamStatus({ state: "none" })).toEqual({
      upstreamRef: null,
      aheadOfOrigin: null,
      behindOfOrigin: null,
      upstreamState: "none",
    });
    expect(
      configuredUpstreamRef({
        state: "tracked",
        ref: "refs/remotes/origin/main",
        aheadBehind: { ahead: 0, behind: 0 },
      }),
    ).toBe("refs/remotes/origin/main");
    expect(configuredUpstreamRef({ state: "gone", ref: "refs/remotes/origin/old" })).toBe(
      "refs/remotes/origin/old",
    );
    expect(configuredUpstreamRef({ state: "unknown" })).toBeNull();
  });

  test("maps CLI failures to authentication states without misclassifying unrelated errors", () => {
    const missing = new ForgeCliMissingError("gh missing");
    const auth = new ForgeAuthenticationError("not logged in", { stderr: "not logged in" });
    expect(isForgeAuthError(missing)).toBe(true);
    expect(isForgeAuthError(auth)).toBe(true);
    expect(isForgeAuthError(new Error("network failed"))).toBe(false);
    expect(forgeAuthStateFromError(missing)).toBe("cli_missing");
    expect(forgeAuthStateFromError(auth)).toBe("unauthenticated");
    expect(forgeAuthStateFromError(new Error("network failed"))).toBe("unauthenticated");
  });

  test("returns a non-Git snapshot after repository discovery fails", async () => {
    const facts = await getCheckoutSnapshotFacts(CWD, {
      runGitCommand: gitFailure("fatal: not a git repository"),
    });
    expect(facts).toEqual({ isGit: false });
  });

  test("returns the public non-Git status contract without attempting derived reads", async () => {
    const status = await getCheckoutStatus(CWD, {
      facts: { isGit: false },
      runGitCommand: gitFailure("unexpected git command"),
    });
    expect(status).toEqual({ isGit: false });
  });

  test("recovers from a transient repository-discovery failure on the next facts read", async () => {
    let attempts = 0;
    const run: RunGitCommand = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("transient discovery failure");
      return { stdout: "", stderr: "", truncated: false, exitCode: 128, signal: null };
    };

    await expect(getCheckoutSnapshotFacts(CWD, { runGitCommand: run })).resolves.toEqual({
      isGit: false,
    });
    await expect(getCheckoutSnapshotFacts(CWD, { runGitCommand: run })).resolves.toEqual({
      isGit: false,
    });
    expect(attempts).toBe(2);
  });
});
