import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkoutResolvedBranch,
  getCheckoutDiff,
  getCheckoutRefDerivedState,
  getCheckoutSnapshotFacts,
  getCheckoutStatus,
  getCommitFileDiff,
  listBranchSuggestions,
  listCheckoutCommits,
  mergeFromBase,
  parseWorktreeList,
  prepareAllChangesIndex,
  pullCurrentBranch,
  pushCurrentBranch,
  readCheckoutCoverageState,
  renameCurrentBranch,
  resolveCheckoutDiffBase,
  setCheckoutBaseBranch,
  snapshotComparisonIndex,
  mergeToBase,
  MergeConflictError,
  resolveBranchCheckout,
} from "./checkout-git.js";
import { createTempDirSync } from "../test-utils/temp-dir.js";

import { createIsolatedGitEnv, isolateTestGitEnv } from "./git-test-env.js";
import { runGitCommand, type RunGitCommand } from "./run-git-command.js";
import { createWorktree } from "./worktree.js";

beforeEach(() => {
  const restore = isolateTestGitEnv();
  vi.stubEnv("GIT_ALLOW_PROTOCOL", "file");
  vi.stubEnv("GIT_TERMINAL_PROMPT", "0");
  vi.stubEnv("LC_ALL", "C");
  vi.stubEnv("GIT_MERGE_AUTOEDIT", "no");
  return restore;
});
afterEach(() => {
  vi.unstubAllEnvs();
});

function git(cwd: string, args: string[], indexFile?: string): string {
  return execFileSync("git", ["-c", "commit.gpgSign=false", ...args], {
    cwd,
    env: { ...createIsolatedGitEnv(), ...(indexFile ? { GIT_INDEX_FILE: indexFile } : {}) },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function createRepository(): { root: string; repo: string } {
  const root = createTempDirSync("checkout-git-upstream-f70-");
  vi.stubEnv("HOME", root);
  vi.stubEnv("XDG_CONFIG_HOME", root);
  vi.stubEnv("PASEO_HOME", join(root, "paseo"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, ["init", "-b", "main"]);
  git(repo, ["config", "--local", "user.name", "Upstream F70"]);
  git(repo, ["config", "--local", "user.email", "upstream-f70@example.test"]);
  writeFileSync(join(repo, "tracked.txt"), "base\n");
  git(repo, ["add", "tracked.txt"]);
  git(repo, ["commit", "-m", "base"]);
  return { root, repo };
}

function commitFile(repo: string, file: string, contents: string, message: string): void {
  writeFileSync(join(repo, file), contents);
  git(repo, ["add", file]);
  git(repo, ["commit", "-m", message]);
}

describe("checkout-git upstream F70", () => {
  it("leaves the checkout unchanged after a failed branch selection and recovers with a valid branch", async () => {
    const { repo } = createRepository();
    const missing = await resolveBranchCheckout(repo, "missing/recovery");
    expect(missing).toEqual({ kind: "not-found" });

    await expect(
      checkoutResolvedBranch({
        cwd: repo,
        resolution: missing,
        requestedBranch: "missing/recovery",
      }),
    ).rejects.toThrow("Branch not found: missing/recovery");
    expect(git(repo, ["branch", "--show-current"]).trim()).toBe("main");

    git(repo, ["branch", "feature/recovery"]);
    const recovered = await resolveBranchCheckout(repo, "feature/recovery");
    expect(recovered).toEqual({ kind: "local", name: "feature/recovery" });
    await expect(
      checkoutResolvedBranch({
        cwd: repo,
        resolution: recovered,
        requestedBranch: "feature/recovery",
      }),
    ).resolves.toEqual({ source: "local" });
    expect(git(repo, ["branch", "--show-current"]).trim()).toBe("feature/recovery");
  });

  it("uses a private index for all-change diffs and cleans it without changing repository state", async () => {
    const { repo } = createRepository();
    git(repo, ["checkout", "-b", "feature/all-diff"]);
    commitFile(repo, "committed.txt", "committed\n", "committed change");
    const indexBefore = readFileSync(join(repo, ".git", "index"));
    writeFileSync(join(repo, "untracked.txt"), "untracked\n");

    const diff = await getCheckoutDiff(repo, {
      mode: "all",
      baseRef: "main",
      includeStructured: true,
    });

    expect(diff.diff).toContain("committed.txt");
    expect(diff.diff).toContain("untracked.txt");
    expect(diff.structured?.map((file) => file.path)).toEqual(["committed.txt", "untracked.txt"]);
    expect(readFileSync(join(repo, ".git", "index"))).toEqual(indexBefore);
    expect(readFileSync(join(repo, "untracked.txt"), "utf8")).toBe("untracked\n");
    expect(git(repo, ["status", "--porcelain"]).trim()).toBe("?? untracked.txt");
  });

  it("aborts a merge conflict and restores the source branch after failed integration", async () => {
    const { repo } = createRepository();
    git(repo, ["checkout", "-b", "feature/conflict"]);
    commitFile(repo, "conflict.txt", "feature\n", "feature conflict");
    git(repo, ["checkout", "main"]);
    commitFile(repo, "conflict.txt", "main\n", "main conflict");
    git(repo, ["checkout", "feature/conflict"]);

    await expect(mergeToBase(repo, { baseRef: "main" })).rejects.toMatchObject({
      name: "MergeConflictError",
      baseRef: "main",
      currentBranch: "feature/conflict",
    } satisfies Partial<MergeConflictError>);
    expect(git(repo, ["branch", "--show-current"]).trim()).toBe("feature/conflict");
    expect(git(repo, ["status", "--porcelain"]).trim()).toBe("");
    expect(() => git(repo, ["rev-parse", "--verify", "MERGE_HEAD"])).toThrow();
  });
});

function bareRemote(root: string, repo: string, name: string) {
  const path = join(root, `${name}.git`);
  git(root, ["init", "--bare", "-b", "main", path]);
  git(repo, ["remote", "add", name, path]);
  return path;
}
function oid(repo: string, ref = "HEAD") {
  return git(repo, ["rev-parse", "--verify", ref]).trim();
}

describe("checkout branch destinations and upstream movement", () => {
  it("rechecks a no-origin destination after push.default changes and recovers when Git confirms the upstream", async () => {
    const { root, repo } = createRepository();
    const mirror = bareRemote(root, repo, "mirror");
    git(repo, ["push", "-u", "mirror", "main"]);
    const base = oid(mirror);
    commitFile(repo, "outgoing.txt", "one\n", "one ahead");
    const tip = oid(repo);
    await expect(getCheckoutStatus(repo)).resolves.toMatchObject({
      currentBranch: "main",
      hasRemote: false,
      pushRemote: "mirror",
      pullRemote: "mirror",
      firstPushRemote: null,
      upstreamState: "tracked",
      upstreamRef: "refs/remotes/mirror/main",
      aheadOfOrigin: 1,
      behindOfOrigin: 0,
    });
    git(repo, ["config", "--local", "push.default", "matching"]);
    await expect(pushCurrentBranch(repo)).rejects.toThrow(
      "Git's push settings do not confirm that destination",
    );
    expect(oid(mirror)).toBe(base);
    await expect(getCheckoutStatus(repo)).resolves.toMatchObject({
      pushRemote: null,
      pullRemote: "mirror",
      aheadOfOrigin: 1,
    });
    git(repo, ["config", "--local", "push.default", "upstream"]);
    await pushCurrentBranch(repo);
    expect(oid(mirror)).toBe(tip);
    await expect(readCheckoutCoverageState(repo)).resolves.toMatchObject({
      branchHead: "main",
      headOid: tip,
      upstreamName: "mirror/main",
      upstreamAheadBehind: { ahead: 0, behind: 0 },
      isDirty: false,
    });
    await renameCurrentBranch(repo, "renamed");
    await expect(pushCurrentBranch(repo)).rejects.toThrow(
      "Push did not send 'renamed' to 'mirror/main' because the branch names differ",
    );
    expect(git(mirror, ["for-each-ref", "--format=%(refname)", "refs/heads"]).trim()).toBe(
      "refs/heads/main",
    );
  });

  it("refuses first publication to the wrong remote, then establishes and refreshes an explicit HEAD mapping", async () => {
    const { root, repo } = createRepository();
    const origin = bareRemote(root, repo, "origin");
    const fork = bareRemote(root, repo, "fork");
    git(repo, ["push", "origin", "main"]);
    git(repo, ["checkout", "-b", "review-local"]);
    git(repo, ["config", "--local", "remote.pushDefault", "fork"]);
    await expect(pushCurrentBranch(repo)).rejects.toThrow(
      "Git is set to push this branch to 'fork'",
    );
    expect(git(fork, ["for-each-ref", "refs/heads"])).toBe("");
    git(repo, ["config", "--local", "branch.review-local.pushRemote", "fork"]);
    git(repo, ["config", "--local", "remote.fork.push", "HEAD:refs/heads/review/topic"]);
    const first = oid(repo);
    await expect(getCheckoutSnapshotFacts(repo)).resolves.toMatchObject({
      pushTarget: { kind: "configured", remoteName: "fork", headRef: "review/topic" },
      pullRequestLookupTarget: { headRef: "review/topic", headSha: first },
      upstreamStatus: { state: "none" },
    });
    await pushCurrentBranch(repo);
    expect(oid(fork, "refs/heads/review/topic")).toBe(first);
    expect(git(repo, ["rev-parse", "--symbolic-full-name", "@{upstream}"]).trim()).toBe(
      "refs/remotes/fork/review/topic",
    );
    const alias = "fork-copy";
    git(repo, ["remote", "add", alias, fork]);
    git(repo, ["config", "--local", "branch.review-local.pushRemote", alias]);
    git(repo, ["config", "--local", `remote.${alias}.push`, "+HEAD:refs/heads/review/topic"]);
    commitFile(repo, "second.txt", "second\n", "advance mapped head");
    await pushCurrentBranch(repo);
    expect(oid(repo, "refs/remotes/fork/review/topic")).toBe(oid(repo));
    expect(oid(fork, "refs/heads/review/topic")).toBe(oid(repo));
    expect(git(origin, ["for-each-ref", "--format=%(refname)", "refs/heads"]).trim()).toBe(
      "refs/heads/main",
    );
    await expect(getCheckoutStatus(repo)).resolves.toMatchObject({
      pushRemote: alias,
      pullRemote: "fork",
      firstPushRemote: null,
      aheadOfOrigin: 0,
      behindOfOrigin: 0,
    });
  });

  it("restores a pruned upstream without confusing an identically named tag or a local branch with the remote", async () => {
    const { root, repo } = createRepository();
    const origin = bareRemote(root, repo, "origin");
    git(repo, ["push", "origin", "main"]);
    git(repo, ["checkout", "-b", "review"]);
    git(repo, ["push", "-u", "origin", "review"]);
    const forkPoint = oid(repo);
    git(repo, ["tag", "review", forkPoint]);
    git(origin, ["update-ref", "-d", "refs/heads/review"]);
    git(repo, ["fetch", "--prune", "origin"]);
    commitFile(repo, "review.txt", "local\n", "local after prune");
    const facts = await getCheckoutSnapshotFacts(repo, { preservedWorktreeDirty: true });
    if (!facts.isGit) throw new Error("Expected repository facts");
    const ref = "refs/remotes/origin/review";
    expect(facts.upstreamStatus).toEqual({ state: "gone", ref });
    await expect(
      getCheckoutStatus(repo, { facts, preservedWorktreeDirty: true }),
    ).resolves.toMatchObject({
      currentBranch: "review",
      upstreamState: "gone",
      upstreamRef: null,
      aheadOfOrigin: null,
      behindOfOrigin: null,
      isDirty: true,
      pullRemote: "origin",
    });
    git(origin, ["update-ref", "refs/heads/review", forkPoint]);
    git(repo, ["fetch", "origin"]);
    const current = { aheadBehind: { ahead: 1, behind: 0 }, diffStat: null };
    expect(
      await getCheckoutRefDerivedState(repo, facts, current, new Set(["origin/review"])),
    ).toEqual({
      ...current,
      upstreamStatus: { state: "tracked", ref, aheadBehind: { ahead: 1, behind: 0 } },
    });
    const suggestions = await listBranchSuggestions(repo, { refMode: "exact", query: "REVIEW" });
    expect(
      suggestions.map(({ name, hasLocal, hasRemote }) => ({ name, hasLocal, hasRemote })),
    ).toEqual([
      { name: "refs/heads/review", hasLocal: true, hasRemote: false },
      { name: ref, hasLocal: false, hasRemote: true },
    ]);
    await pushCurrentBranch(repo);
    expect(oid(origin, "refs/heads/review")).toBe(oid(repo));
    expect(oid(repo, "refs/tags/review")).toBe(forkPoint);
    expect(await getCheckoutStatus(repo)).toMatchObject({
      currentBranch: "review",
      isDirty: false,
      upstreamState: "tracked",
      upstreamRef: ref,
      aheadOfOrigin: 0,
      behindOfOrigin: 0,
    });
  });

  it.each(["true", "false"])(
    "aborts a conflicting pull with rebase=%s, preserves the local commit, and synchronizes after the peer repairs the conflict",
    async (rebase) => {
      const { root, repo } = createRepository();
      const origin = bareRemote(root, repo, "origin");
      git(repo, ["push", "-u", "origin", "main"]);
      git(repo, ["config", "--local", "pull.rebase", rebase]);
      const peer = join(root, "peer");
      git(root, ["clone", "--no-local", origin, peer]);
      git(peer, ["config", "--local", "user.name", "Peer"]);
      git(peer, ["config", "--local", "user.email", "peer@example.test"]);
      commitFile(repo, "tracked.txt", "local\n", "local change");
      const local = oid(repo);
      commitFile(peer, "tracked.txt", "peer\n", "peer change");
      git(peer, ["push", "origin", "main"]);
      const aborted: { operation: string; conflicts: string }[] = [];
      const observeAbort: RunGitCommand = (args, options) => {
        if (args[1] === "--abort")
          aborted.push({
            operation: args[0],
            conflicts: git(options.cwd, ["diff", "--name-only", "--diff-filter=U"]),
          });
        return runGitCommand(args, options);
      };
      await expect(
        pullCurrentBranch(repo, undefined, { runGitCommand: observeAbort }),
      ).rejects.toThrow("Git command failed: git pull (exit code: 1, signal: none)");
      expect(aborted).toEqual([
        { operation: rebase === "true" ? "rebase" : "merge", conflicts: "tracked.txt\n" },
      ]);
      expect(oid(repo)).toBe(local);
      expect(git(repo, ["status", "--porcelain"])).toBe("");
      expect(readFileSync(join(repo, "tracked.txt"), "utf8")).toBe("local\n");
      expect(
        ["MERGE_HEAD", "rebase-merge", "rebase-apply"].filter((name) =>
          existsSync(join(repo, ".git", name)),
        ),
      ).toEqual([]);
      expect(await readCheckoutCoverageState(repo)).toMatchObject({
        branchHead: "main",
        headOid: local,
        upstreamAheadBehind: { ahead: 1, behind: 1 },
        isDirty: false,
      });
      commitFile(peer, "tracked.txt", "base\n", "restore shared version");
      commitFile(peer, "incoming.txt", "peer\n", "incoming only");
      git(peer, ["push", "origin", "main"]);
      await pullCurrentBranch(repo);
      expect(readFileSync(join(repo, "tracked.txt"), "utf8")).toBe("local\n");
      expect(readFileSync(join(repo, "incoming.txt"), "utf8")).toBe("peer\n");
      expect(await readCheckoutCoverageState(repo)).toMatchObject({
        branchHead: "main",
        upstreamAheadBehind: { ahead: rebase === "true" ? 1 : 2, behind: 0 },
        isDirty: false,
      });
      await pushCurrentBranch(repo);
      expect(oid(origin)).toBe(oid(repo));
      expect(git(repo, ["status", "--porcelain"])).toBe("");
    },
  );
});

describe("checkout comparisons and integration", () => {
  it("restores deleted base paths in the comparison index only and ignores whitespace-only edits", async () => {
    const { repo } = createRepository();
    git(repo, ["checkout", "-b", "rewrite"]);
    git(repo, ["rm", "tracked.txt"]);
    git(repo, ["commit", "-m", "remove tracked path"]);
    writeFileSync(join(repo, "tracked.txt"), "replacement\n");
    writeFileSync(join(repo, "draft.txt"), "keep staged\n");
    git(repo, ["add", "draft.txt"]);
    const index = join(repo, ".git", "index");
    const before = readFileSync(index);
    const snapshot = await prepareAllChangesIndex(repo, "refs/heads/main");
    if (!snapshot) throw new Error("Missing comparison index for recreated path");
    try {
      expect(git(repo, ["ls-files"], snapshot.indexFile)).toBe("draft.txt\ntracked.txt\n");
      expect(git(repo, ["show", ":tracked.txt"], snapshot.indexFile)).toBe("base\n");
      expect(git(repo, ["ls-files"])).toBe("draft.txt\n");
    } finally {
      await snapshot.cleanup();
    }
    expect(existsSync(snapshot.indexFile)).toBe(false);
    const comparison = {
      mode: "all",
      baseRef: "refs/heads/main",
      includeStructured: true,
    } satisfies import("./checkout-git.js").CheckoutDiffCompare;
    const diff = await getCheckoutDiff(repo, comparison);
    expect(diff.structured).toMatchObject([
      { path: "draft.txt", isNew: true, additions: 1, deletions: 0 },
      { path: "tracked.txt", isNew: false, isDeleted: false, additions: 1, deletions: 1 },
    ]);
    expect(diff.diff).toContain("-base\n+replacement");
    writeFileSync(join(repo, "tracked.txt"), "base  \n");
    const ignored = await getCheckoutDiff(repo, { ...comparison, ignoreWhitespace: true });
    expect(ignored.structured?.map((file) => file.path)).toEqual(["draft.txt"]);
    expect(ignored.diff).not.toContain("tracked.txt");
    expect(readFileSync(index)).toEqual(before);
    expect(git(repo, ["status", "--porcelain"])).toBe("A  draft.txt\n?? tracked.txt\n");
  });

  it("snapshots an unborn checkout without creating a real index and diffs the first staged and untracked paths", async () => {
    const { root } = createRepository();
    const fresh = join(root, "fresh");
    git(root, ["init", "-b", "trunk", fresh]);
    const snapshot = await snapshotComparisonIndex(fresh);
    try {
      expect(git(fresh, ["ls-files", "--stage"], snapshot.indexFile)).toBe("");
    } finally {
      await snapshot.cleanup();
    }
    expect(existsSync(snapshot.indexFile)).toBe(false);
    expect(existsSync(join(fresh, ".git", "index"))).toBe(false);
    writeFileSync(join(fresh, "first.txt"), "first\nline\n");
    git(fresh, ["add", "first.txt"]);
    writeFileSync(join(fresh, "second.txt"), "second\n");
    expect(await readCheckoutCoverageState(fresh)).toMatchObject({
      isUnborn: true,
      branchHead: null,
      headOid: null,
      isDirty: true,
      hasUntracked: true,
    });
    const diff = await getCheckoutDiff(fresh, { mode: "uncommitted", includeStructured: true });
    expect(diff.structured).toMatchObject([
      { path: "first.txt", isNew: true, additions: 2 },
      { path: "second.txt", isNew: true, additions: 1 },
    ]);
    expect(git(fresh, ["ls-files"])).toBe("first.txt\n");
  });

  it("pins a managed base to an exact local ref despite a same-name tag, then replaces it from a nested cwd", async () => {
    const { root, repo } = createRepository();
    const context = { worktreesRoot: join(root, "worktrees"), paseoHome: join(root, "home") };
    git(repo, ["tag", "release"]);
    git(repo, ["checkout", "-b", "release"]);
    commitFile(repo, "release.txt", "release\n", "release tip");
    const release = oid(repo);
    git(repo, ["checkout", "main"]);
    const { worktreePath } = await createWorktree({
      cwd: repo,
      ...context,
      worktreeSlug: "experiment",
      source: { kind: "branch-off", branchName: "experiment", baseBranch: "main" },
    });
    const nested = join(worktreePath, "sub");
    mkdirSync(nested);
    await expect(setCheckoutBaseBranch({ cwd: repo, baseRef: "release", context })).rejects.toThrow(
      "Workspace is not a Paseo worktree",
    );
    const selected = await setCheckoutBaseBranch({
      cwd: nested,
      baseRef: "refs/heads/release",
      context,
    });
    expect(selected).toBe("refs/heads/release");
    await expect(
      setCheckoutBaseBranch({ cwd: nested, baseRef: "refs/heads/disappeared", context }),
    ).rejects.toThrow("Base branch not found: refs/heads/disappeared");
    expect(await getCheckoutStatus(nested, context)).toMatchObject({
      isPaseoOwnedWorktree: true,
      currentBranch: "experiment",
      baseRef: "release",
      baseRefExact: selected,
      comparisonBaseRef: selected,
      worktreeRelativeCwd: "sub",
      aheadBehind: { ahead: 0, behind: 1 },
    });
    await mergeFromBase(worktreePath, { baseRef: "release" }, context);
    expect(oid(worktreePath)).toBe(release);
    expect(readFileSync(join(worktreePath, "release.txt"), "utf8")).toBe("release\n");
    expect(
      await setCheckoutBaseBranch({ cwd: worktreePath, baseRef: "refs/tags/release", context }),
    ).toBe("refs/tags/release");
    expect(await resolveCheckoutDiffBase(worktreePath, { mode: "base" }, context)).toBe(
      "refs/tags/release",
    );
    const diff = await getCheckoutDiff(
      worktreePath,
      { mode: "base", includeStructured: true },
      context,
    );
    expect(diff.structured).toMatchObject([{ path: "release.txt", additions: 1, isNew: true }]);
    expect(parseWorktreeList(git(repo, ["worktree", "list", "--porcelain"]))).toEqual([
      { path: repo, branchRef: "refs/heads/main" },
      { path: worktreePath, branchRef: "refs/heads/experiment" },
    ]);
  });

  it("distinguishes binary, absent and literal pathspec-like names in a detached commit", async () => {
    const { repo } = createRepository();
    writeFileSync(join(repo, "binary.bin"), Buffer.from([0, 50, 11, 0]));
    writeFileSync(join(repo, "[ab].txt"), "literal\n");
    writeFileSync(join(repo, "a.txt"), "other\n");
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-m", "mixed content"]);
    const sha = oid(repo);
    git(repo, ["checkout", "--detach", sha]);
    expect(await getCommitFileDiff({ cwd: repo, sha, path: "binary.bin" })).toBeNull();
    expect(await getCommitFileDiff({ cwd: repo, sha, path: "tracked.txt" })).toBeNull();
    expect(await getCommitFileDiff({ cwd: repo, sha, path: "[ab].txt" })).toMatchObject({
      path: "[ab].txt",
      additions: 1,
      isNew: true,
    });
    expect(await listCheckoutCommits({ cwd: repo })).toEqual({ baseRef: null, commits: [] });
    await expect(renameCurrentBranch(repo, "new")).rejects.toThrow(
      "Cannot rename branch in detached HEAD state",
    );
    await expect(pushCurrentBranch(repo)).rejects.toThrow(
      "Unable to determine current branch for push",
    );
    await expect(pullCurrentBranch(repo)).rejects.toThrow(
      "Unable to determine current branch for pull",
    );
    expect(oid(repo)).toBe(sha);
  });
});
