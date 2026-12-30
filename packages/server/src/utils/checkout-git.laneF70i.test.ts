import { isolateTestGitEnv } from "./git-test-env.js";
import { createTempDirSync } from "../test-utils/temp-dir.js";
import { beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  getCommitFileDiff,
  getCheckoutRefDerivedState,
  getCheckoutWorktreeState,
  getPullRequestStatus,
  listCheckoutCommits,
  renameCurrentBranch,
  getCheckoutSnapshotFacts,
} from "./checkout-git.js";
import type { ForgeService, CurrentPullRequestStatus } from "../services/forge-service.js";

beforeEach(() => isolateTestGitEnv());

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function repo(): { root: string; path: string } {
  const root = createTempDirSync("checkout-laneF70i-");
  const path = join(root, "repo");
  mkdirSync(path);
  git(path, ["init", "-b", "main"]);
  git(path, ["config", "user.name", "F70i"]);
  git(path, ["config", "user.email", "f70i@example.test"]);
  writeFileSync(join(path, "file.txt"), "one\n");
  git(path, ["add", "file.txt"]);
  git(path, ["commit", "-m", "one"]);
  return { root, path };
}

function forge(status: CurrentPullRequestStatus | null): ForgeService {
  return {
    listPullRequests: async () => [],
    listIssues: async () => [],
    searchIssuesAndPrs: async () => ({
      items: [],
      featuresEnabled: true,
      authState: "authenticated",
      githubFeaturesEnabled: true,
    }),
    getPullRequest: async () => {
      throw new Error("not used");
    },
    getPullRequestHeadRef: async () => "feature",
    getPullRequestCheckoutTarget: async () => {
      throw new Error("not used");
    },
    getCurrentPullRequestStatus: async () => status,
    getPullRequestTimeline: async () => ({
      prNumber: 0,
      repoOwner: "",
      repoName: "",
      items: [],
      truncated: false,
      error: null,
    }),
    getCheckDetails: async () => ({
      checkRunId: 0,
      workflowRunId: null,
      name: "",
      status: null,
      conclusion: null,
      url: null,
      detailsUrl: null,
      output: null,
      annotations: [],
      failedJobs: [],
      truncated: false,
    }),
    enablePullRequestAutoMerge: async () => ({ success: true }),
    disablePullRequestAutoMerge: async () => ({ success: true }),
    createPullRequest: async () => ({ url: "https://example.test/pr/1", number: 1 }),
    mergePullRequest: async () => ({ success: true }),
    isAuthenticated: async () => true,
    invalidate: () => {},
  };
}

describe("checkout-git lane F70i", () => {
  it("lists workspace and base commits, including file history and rename-aware commit diffs", async () => {
    const fixture = repo();
    git(fixture.path, ["checkout", "-b", "feature/history"]);
    writeFileSync(join(fixture.path, "file.txt"), "one\ntwo\n");
    git(fixture.path, ["add", "file.txt"]);
    git(fixture.path, ["commit", "-m", "second"]);
    git(fixture.path, ["mv", "file.txt", "renamed.txt"]);
    writeFileSync(join(fixture.path, "renamed.txt"), "one\ntwo\nthree\n");
    git(fixture.path, ["add", "renamed.txt"]);
    git(fixture.path, ["commit", "-m", "rename"]);

    const history = await listCheckoutCommits({ cwd: fixture.path });
    expect(history.baseRef).toBe("main");
    expect(history.commits.slice(0, 2).map((commit) => commit.subject)).toEqual([
      "rename",
      "second",
    ]);
    const renamedCommitFiles = history.commits
      .flatMap((commit) => commit.files)
      .map((file) => file.path);
    expect(renamedCommitFiles).toContain("renamed.txt");
    const renameCommit = history.commits.find((commit) => commit.subject === "rename");
    if (!renameCommit) throw new Error("rename commit missing");
    const diff = await getCommitFileDiff({
      cwd: fixture.path,
      sha: renameCommit.sha,
      path: "renamed.txt",
    });
    expect(diff).toMatchObject({
      path: "renamed.txt",
      additions: 1,
      deletions: 0,
    });
    expect(
      diff?.hunks[0]?.lines.some((line) => line.type === "add" && line.content === "three"),
    ).toBe(true);
  });

  it("renames the current branch and exposes dirty worktree state with forced shortstat", async () => {
    const fixture = repo();
    writeFileSync(join(fixture.path, "file.txt"), "one\ntwo\n");
    await renameCurrentBranch(fixture.path, "renamed/main");
    expect(git(fixture.path, ["branch", "--show-current"]).trim()).toBe("renamed/main");
    const snapshot = await getCheckoutSnapshotFacts(fixture.path);
    if (!snapshot.isGit) throw new Error("expected git facts");
    const worktreeState = await getCheckoutWorktreeState(fixture.path, { facts: snapshot });
    expect(worktreeState.isDirty).toBe(true);
    expect(worktreeState.diffStat).toBeNull();
  });

  it("refreshes ref-derived state only for moved comparison and upstream refs", async () => {
    const fixture = repo();
    git(fixture.path, ["checkout", "-b", "feature/ref"]);
    const origin = join(fixture.root, "origin.git");
    git(fixture.root, ["init", "--bare", "-b", "main", origin]);
    git(fixture.path, ["remote", "add", "origin", origin]);
    git(fixture.path, ["push", "-u", "origin", "feature/ref"]);
    git(fixture.path, ["commit", "--allow-empty", "-m", "ahead of upstream"]);
    const facts = await getCheckoutSnapshotFacts(fixture.path);
    if (!facts.isGit) throw new Error("expected a Git checkout");
    expect(facts.baseRefBranch).toEqual({ branch: "main", remote: null, isCurrent: false });
    const ref = "refs/remotes/origin/feature/ref";
    const tracked = { state: "tracked", ref, aheadBehind: { ahead: 1, behind: 0 } };
    expect(facts.upstreamStatus).toEqual(tracked);
    const current = { aheadBehind: { ahead: 1, behind: 0 }, diffStat: null };
    git(fixture.path, ["push", "origin", "feature/ref"]);
    await expect(
      getCheckoutRefDerivedState(fixture.path, facts, current, new Set(["origin/other"])),
    ).resolves.toEqual({ ...current, upstreamStatus: tracked });
    await expect(
      getCheckoutRefDerivedState(fixture.path, facts, current, new Set([ref])),
    ).resolves.toEqual({
      ...current,
      upstreamStatus: { state: "tracked", ref, aheadBehind: { ahead: 0, behind: 0 } },
    });
  });

  it("caches PR status and returns an authenticated result from the forge boundary", async () => {
    const fixture = repo();
    git(fixture.path, ["checkout", "-b", "feature/status"]);
    const status: CurrentPullRequestStatus = {
      number: 4,
      repoOwner: "acme",
      repoName: "repo",
      url: "https://example.test/pr/4",
      title: "Status",
      state: "open",
      baseRefName: "main",
      headRefName: "feature/status",
      isMerged: false,
      mergeable: "MERGEABLE",
      checks: [],
      checksStatus: "success",
      reviewDecision: null,
    };
    const result = await getPullRequestStatus(fixture.path, forge(status));
    expect(result).toEqual({ status, authState: "authenticated", githubFeaturesEnabled: true });
    const refreshed = forge(null);
    await expect(getPullRequestStatus(fixture.path, refreshed)).resolves.toEqual(result);
    await expect(
      getPullRequestStatus(fixture.path, refreshed, { force: true, reason: "manual-refresh" }),
    ).resolves.toEqual({ status: null, authState: "authenticated", githubFeaturesEnabled: true });
  });
});
