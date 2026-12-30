import { createTempDirSync } from "../test-utils/temp-dir.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  __resetCheckoutShortstatCacheForTests,
  checkoutResolvedBranch,
  commitAll,
  discardChanges,
  getCheckoutDiff,
  getCheckoutRefDerivedState,
  getCheckoutShortstat,
  getCheckoutSnapshotFacts,
  getCheckoutStatus,
  listBranchSuggestions,
  mergeFromBase,
  mergeToBase,
  resolveBranchCheckout,
} from "./checkout-git.js";

import { resolveRepositoryDefaultBranch } from "./worktree-base-ref.js";
import { isolateTestGitEnv } from "./git-test-env.js";

beforeEach(() => isolateTestGitEnv());

interface RepoFixture {
  root: string;
  repo: string;
}

afterEach(() => {
  __resetCheckoutShortstatCacheForTests();
});

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function createRepo(defaultBranch = "main"): RepoFixture {
  const root = createTempDirSync("checkout-deep-");
  const repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, ["init", "-b", defaultBranch]);
  git(repo, ["config", "user.name", "Paseo deep coverage"]);
  git(repo, ["config", "user.email", "deep-coverage@example.test"]);
  git(repo, ["config", "commit.gpgSign", "false"]);
  writeFileSync(join(repo, "tracked.txt"), "base\n");
  git(repo, ["add", "tracked.txt"]);
  git(repo, ["commit", "-m", "base"]);
  return { root, repo };
}

function addCommit(repo: string, path: string, contents: string, message: string): void {
  writeFileSync(join(repo, path), contents);
  git(repo, ["add", path]);
  git(repo, ["commit", "-m", message]);
}

function createOrigin(fixture: RepoFixture): string {
  const origin = join(fixture.root, "origin.git");
  git(fixture.root, ["init", "--bare", "-b", "main", origin]);
  git(fixture.repo, ["remote", "add", "origin", origin]);
  git(fixture.repo, ["push", "-u", "origin", "main"]);
  return origin;
}

describe("checkout-git uncovered execution paths", () => {
  it("builds status, snapshot facts, branch suggestions, and base diff from a tracked remote", async () => {
    const fixture = createRepo();
    createOrigin(fixture);
    git(fixture.repo, ["checkout", "-b", "feature/deep"]);
    addCommit(fixture.repo, "feature.txt", "feature\n", "feature commit");
    git(fixture.repo, ["push", "-u", "origin", "feature/deep"]);
    writeFileSync(join(fixture.repo, "tracked.txt"), "base changed\n");
    writeFileSync(join(fixture.repo, "untracked.txt"), "new\n");

    const facts = await getCheckoutSnapshotFacts(fixture.repo);
    expect(facts).toMatchObject({
      isGit: true,
      currentBranch: "feature/deep",
      branchRemoteName: "origin",
      branchMergeRef: "refs/heads/feature/deep",
      remoteUrl: join(fixture.root, "origin.git"),
      resolvedBaseRef: "main",
    });

    const status = await getCheckoutStatus(fixture.repo);
    expect(status).toMatchObject({
      isGit: true,
      currentBranch: "feature/deep",
      isDirty: true,
      hasRemote: true,
      upstreamRef: "refs/remotes/origin/feature/deep",
      aheadOfOrigin: 0,
      behindOfOrigin: 0,
      baseRef: "main",
      isPaseoOwnedWorktree: false,
    });

    const suggestions = await listBranchSuggestions(fixture.repo, { query: "DEEP", limit: 5 });
    expect(suggestions).toEqual([
      expect.objectContaining({
        name: "feature/deep",
        hasLocal: true,
        hasRemote: true,
        localAhead: 0,
        localBehind: 0,
      }),
    ]);

    const diff = await getCheckoutDiff(fixture.repo, {
      mode: "base",
      baseRef: "main",
      includeStructured: true,
      ignoreWhitespace: true,
    });
    expect(diff.diff).toContain("feature.txt");
    expect(diff.diff).not.toContain("tracked.txt");
    expect(diff.structured?.map((file) => file.path)).toEqual(["feature.txt"]);
  });

  it("resolves, creates, and checks out a remote-only branch, then identifies the default branch", async () => {
    const fixture = createRepo();
    const origin = createOrigin(fixture);
    const writer = join(fixture.root, "writer");
    git(fixture.root, ["clone", origin, writer]);
    git(writer, ["config", "user.name", "Remote writer"]);
    git(writer, ["config", "user.email", "remote@example.test"]);
    git(writer, ["checkout", "-b", "remote-only"]);
    addCommit(writer, "remote.txt", "remote\n", "remote branch");
    git(writer, ["push", "origin", "HEAD:refs/heads/remote-only"]);
    git(fixture.repo, ["fetch", "origin"]);

    await expect(resolveBranchCheckout(fixture.repo, " remote-only ")).rejects.toThrow(
      "Invalid branch:  remote-only ",
    );
    const resolution = await resolveBranchCheckout(fixture.repo, "remote-only");
    expect(resolution).toEqual({
      kind: "remote-only",
      name: "remote-only",
      remoteRef: "origin/remote-only",
    });
    await expect(
      checkoutResolvedBranch({ cwd: fixture.repo, resolution, requestedBranch: "remote-only" }),
    ).resolves.toEqual({ source: "remote" });
    expect(git(fixture.repo, ["branch", "--show-current"]).trim()).toBe("remote-only");
    expect(readFileSync(join(fixture.repo, "remote.txt"), "utf8")).toBe("remote\n");

    git(fixture.repo, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
    await expect(resolveRepositoryDefaultBranch(fixture.repo)).resolves.toBe("main");
  });

  it("discards staged, modified, renamed, and untracked paths without touching an unrelated file", async () => {
    const fixture = createRepo();
    writeFileSync(join(fixture.repo, "tracked.txt"), "modified\n");
    writeFileSync(join(fixture.repo, "staged.txt"), "staged\n");
    git(fixture.repo, ["add", "staged.txt"]);
    git(fixture.repo, ["mv", "tracked.txt", "renamed.txt"]);
    writeFileSync(join(fixture.repo, "unrelated.txt"), "keep\n");

    await discardChanges(fixture.repo, ["tracked.txt", "renamed.txt", "staged.txt"]);
    expect(readFileSync(join(fixture.repo, "tracked.txt"), "utf8")).toBe("base\n");
    expect(readFileSync(join(fixture.repo, "unrelated.txt"), "utf8")).toBe("keep\n");
    expect(() => readFileSync(join(fixture.repo, "renamed.txt"), "utf8")).toThrow();
    expect(() => readFileSync(join(fixture.repo, "staged.txt"), "utf8")).toThrow();

    await discardChanges(fixture.repo, []);
    expect(readFileSync(join(fixture.repo, "unrelated.txt"), "utf8")).toBe("keep\n");
  });

  it("uses the shortstat cache and refreshes ref-derived state when the upstream moves", async () => {
    const fixture = createRepo();
    const origin = createOrigin(fixture);
    git(fixture.repo, ["checkout", "-b", "feature/ref-state"]);
    addCommit(fixture.repo, "feature.txt", "one\n", "feature");
    git(fixture.repo, ["push", "-u", "origin", "feature/ref-state"]);

    const first = await getCheckoutShortstat(fixture.repo);
    const second = await getCheckoutShortstat(fixture.repo);
    expect(first).toEqual(second);
    expect(first).toMatchObject({ additions: 1, deletions: 0 });

    const facts = await getCheckoutSnapshotFacts(fixture.repo);
    if (!facts.isGit) {
      throw new Error("expected a git checkout");
    }
    addCommit(fixture.repo, "upstream.txt", "upstream\n", "upstream move");
    git(fixture.repo, ["push", "origin", "feature/ref-state"]);
    git(fixture.repo, ["fetch", origin]);
    const currentStatus = await getCheckoutStatus(fixture.repo);
    const derived = await getCheckoutRefDerivedState(
      fixture.repo,
      facts,
      { aheadBehind: currentStatus.isGit ? currentStatus.aheadBehind : null, diffStat: first },
      new Set(["origin/feature/ref-state"]),
    );
    expect(derived.upstreamStatus).toEqual({
      state: "tracked",
      ref: "refs/remotes/origin/feature/ref-state",
      aheadBehind: { ahead: 0, behind: 0 },
    });
    expect(derived.diffStat).toEqual(expect.objectContaining({ additions: 1, deletions: 0 }));
  });

  it("reports a merge-from-base conflict after aborting the in-progress merge", async () => {
    const fixture = createRepo();
    git(fixture.repo, ["checkout", "-b", "feature/conflict"]);
    addCommit(fixture.repo, "tracked.txt", "feature\n", "feature conflict");
    git(fixture.repo, ["checkout", "main"]);
    addCommit(fixture.repo, "tracked.txt", "main\n", "main conflict");
    git(fixture.repo, ["checkout", "feature/conflict"]);

    await expect(mergeFromBase(fixture.repo, { baseRef: "main" })).rejects.toMatchObject({
      name: "MergeFromBaseConflictError",
      baseRef: "refs/heads/main",
      currentBranch: "feature/conflict",
      conflictFiles: ["tracked.txt", "tracked.txt", "tracked.txt", "tracked.txt", "tracked.txt"],
    });
    expect(git(fixture.repo, ["branch", "--show-current"]).trim()).toBe("feature/conflict");
    expect(git(fixture.repo, ["status", "--porcelain"]).trim()).toBe("");
  });

  it("squash-merges a feature branch into base and restores the original checkout", async () => {
    const fixture = createRepo();
    git(fixture.repo, ["checkout", "-b", "feature/squash"]);
    addCommit(fixture.repo, "one.txt", "one\n", "one");
    addCommit(fixture.repo, "two.txt", "two\n", "two");
    const operationCwd = await mergeToBase(fixture.repo, {
      baseRef: "main",
      mode: "squash",
      commitMessage: "squashed feature",
    });

    expect(operationCwd).toBe(fixture.repo);
    expect(git(fixture.repo, ["branch", "--show-current"]).trim()).toBe("feature/squash");
    git(fixture.repo, ["checkout", "main"]);
    expect(git(fixture.repo, ["log", "-1", "--pretty=%s"]).trim()).toBe("squashed feature");
    expect(readFileSync(join(fixture.repo, "one.txt"), "utf8")).toBe("one\n");
  });

  it("commits all changes and exposes a not-git-repository error", async () => {
    const fixture = createRepo();
    writeFileSync(join(fixture.repo, "tracked.txt"), "committed\n");
    await commitAll(fixture.repo, "deep commit");
    expect(git(fixture.repo, ["log", "-1", "--pretty=%s"]).trim()).toBe("deep commit");
    await expect(getCheckoutStatus(join(fixture.root, "missing"))).resolves.toEqual({
      isGit: false,
    });
  });
});
