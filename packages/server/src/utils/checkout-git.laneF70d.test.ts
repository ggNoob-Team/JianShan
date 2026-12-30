import { isolateTestGitEnv } from "./git-test-env.js";
import { createTempDirSync } from "../test-utils/temp-dir.js";
import { beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  commitChanges,
  discardChanges,
  getCheckoutDiff,
  getCheckoutStatus,
  getCurrentBranch,
  getMainRepoRoot,
  isForgeAuthError,
  forgeAuthStateFromError,
  MergeConflictError,
  mergeToBase,
  pullCurrentBranch,
  pushCurrentBranch,
} from "./checkout-git.js";
import { createGitHubService, GitHubAuthenticationError } from "../services/github-service.js";

interface RepositoryFixture {
  root: string;
  repo: string;
}

beforeEach(() => isolateTestGitEnv());

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function createRepository(): RepositoryFixture {
  const root = createTempDirSync("checkout-laneF70d-");
  const repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, ["init", "-b", "main"]);
  git(repo, ["config", "user.name", "Lane F70d"]);
  git(repo, ["config", "user.email", "lane-f70d@example.test"]);
  writeFileSync(join(repo, "tracked.txt"), "base\n");
  git(repo, ["add", "tracked.txt"]);
  git(repo, ["commit", "-m", "base"]);
  return { root, repo };
}

function commitFile(repo: string, name: string, contents: string, message: string): void {
  writeFileSync(join(repo, name), contents);
  git(repo, ["add", name]);
  git(repo, ["commit", "-m", message]);
}

describe("checkout-git lane F70d", () => {
  it("identifies normal, detached, and non-repository states and returns structured diffs", async () => {
    const fixture = createRepository();
    await expect(getCheckoutStatus(fixture.repo)).resolves.toMatchObject({
      isGit: true,
      repoRoot: fixture.repo,
      currentBranch: "main",
      isDirty: false,
      hasRemote: false,
      isPaseoOwnedWorktree: false,
    });
    await expect(getCurrentBranch(fixture.repo)).resolves.toBe("main");
    await expect(getMainRepoRoot(fixture.repo)).resolves.toBe(fixture.repo);

    const head = git(fixture.repo, ["rev-parse", "HEAD"]).trim();
    git(fixture.repo, ["checkout", "--detach", head]);
    await expect(getCurrentBranch(fixture.repo)).resolves.toBeNull();
    await expect(getCheckoutStatus(fixture.repo)).resolves.toMatchObject({
      isGit: true,
      currentBranch: null,
      isDirty: false,
    });
    git(fixture.repo, ["checkout", "main"]);

    writeFileSync(join(fixture.repo, "tracked.txt"), "changed\n");
    writeFileSync(join(fixture.repo, "new.txt"), "new\n");
    writeFileSync(join(fixture.repo, "binary.bin"), Buffer.from([0, 1, 2, 3]));
    const diff = await getCheckoutDiff(fixture.repo, {
      mode: "uncommitted",
      includeStructured: true,
    });
    expect(diff.diff).toContain("tracked.txt");
    expect(diff.structured?.map((file) => file.path).sort()).toEqual([
      "binary.bin",
      "new.txt",
      "tracked.txt",
    ]);
    expect(diff.structured?.find((file) => file.path === "binary.bin")).toMatchObject({
      path: "binary.bin",
      status: "binary",
      isNew: true,
      isDeleted: false,
      additions: 0,
      deletions: 0,
      hunks: [],
    });
    const nonGitDir = join(fixture.root, "not-a-repo");
    mkdirSync(nonGitDir);
    await expect(getCheckoutStatus(nonGitDir)).resolves.toEqual({ isGit: false });
    await expect(getMainRepoRoot(nonGitDir)).rejects.toThrow(
      /Git command failed: git rev-parse --git-common-dir/,
    );
  });

  it("commits selected changes, discards paths, and rolls back a merge conflict", async () => {
    const fixture = createRepository();
    writeFileSync(join(fixture.repo, "tracked.txt"), "selected\n");
    writeFileSync(join(fixture.repo, "kept.txt"), "kept\n");
    git(fixture.repo, ["add", "tracked.txt"]);
    await commitChanges(fixture.repo, { message: "selected commit", addAll: false });
    expect(git(fixture.repo, ["log", "-1", "--pretty=%s"]).trim()).toBe("selected commit");
    expect(readFileSync(join(fixture.repo, "kept.txt"), "utf8")).toBe("kept\n");

    writeFileSync(join(fixture.repo, "tracked.txt"), "discarded\n");
    writeFileSync(join(fixture.repo, "throwaway.txt"), "throwaway\n");
    await discardChanges(fixture.repo, ["tracked.txt", "throwaway.txt"]);
    expect(readFileSync(join(fixture.repo, "tracked.txt"), "utf8")).toBe("selected\n");
    expect(existsSync(join(fixture.repo, "throwaway.txt"))).toBe(false);

    git(fixture.repo, ["checkout", "-b", "feature/conflict"]);
    commitFile(fixture.repo, "conflict.txt", "feature\n", "feature conflict");
    git(fixture.repo, ["checkout", "main"]);
    commitFile(fixture.repo, "conflict.txt", "main\n", "main conflict");
    git(fixture.repo, ["checkout", "feature/conflict"]);
    await expect(mergeToBase(fixture.repo, { baseRef: "main" })).rejects.toBeInstanceOf(
      MergeConflictError,
    );
    expect(git(fixture.repo, ["branch", "--show-current"]).trim()).toBe("feature/conflict");
    expect(git(fixture.repo, ["status", "--porcelain"]).trim()).toBe("?? kept.txt");
    expect(readFileSync(join(fixture.repo, "kept.txt"), "utf8")).toBe("kept\n");
  });

  it("pushes and pulls through a local bare origin and reports missing remotes", async () => {
    const fixture = createRepository();
    const origin = join(fixture.root, "origin.git");
    git(fixture.root, ["init", "--bare", "-b", "main", origin]);
    git(fixture.repo, ["remote", "add", "origin", origin]);
    git(fixture.repo, ["push", "-u", "origin", "main"]);
    git(fixture.repo, ["checkout", "-b", "feature/push"]);
    commitFile(fixture.repo, "push.txt", "push\n", "push commit");
    const forgeService = createGitHubService({
      runner: async () => ({ stdout: "", stderr: "" }),
      resolveGhPath: async () => "/usr/bin/gh",
    });
    await pushCurrentBranch(fixture.repo, forgeService);
    expect(
      git(fixture.root, ["--git-dir", origin, "rev-parse", "refs/heads/feature/push"]).trim(),
    ).toBe(git(fixture.repo, ["rev-parse", "HEAD"]).trim());

    const clone = join(fixture.root, "clone");
    git(fixture.root, ["clone", origin, clone]);
    git(clone, ["config", "user.name", "Clone"]);
    git(clone, ["config", "user.email", "clone@example.test"]);
    git(clone, ["checkout", "feature/push"]);
    commitFile(clone, "pull.txt", "pull\n", "pull commit");
    git(clone, ["push", "origin", "feature/push"]);
    await pullCurrentBranch(fixture.repo);
    expect(readFileSync(join(fixture.repo, "pull.txt"), "utf8")).toBe("pull\n");

    const noRemote = createRepository();
    await expect(pushCurrentBranch(noRemote.repo)).rejects.toThrow(
      "Remote 'origin' is not configured.",
    );
    await expect(pullCurrentBranch(noRemote.repo)).rejects.toThrow(
      "There is no tracking information for the current branch.",
    );
    await expect(getCheckoutStatus(noRemote.repo)).resolves.toMatchObject({
      isGit: true,
      currentBranch: "main",
      upstreamState: "none",
      pullRemote: null,
      isDirty: false,
    });

    git(noRemote.repo, ["checkout", "-b", "local-source"]);
    commitFile(noRemote.repo, "local.txt", "local update\n", "local update");
    git(noRemote.repo, ["checkout", "main"]);
    git(noRemote.repo, ["branch", "--set-upstream-to=local-source", "main"]);
    await pullCurrentBranch(noRemote.repo);
    expect(git(noRemote.repo, ["rev-parse", "HEAD"])).toBe(
      git(noRemote.repo, ["rev-parse", "local-source"]),
    );
    expect(readFileSync(join(noRemote.repo, "local.txt"), "utf8")).toBe("local update\n");
    await expect(getCheckoutStatus(noRemote.repo)).resolves.toMatchObject({
      isGit: true,
      currentBranch: "main",
      pullRemote: ".",
      isDirty: false,
    });
  });

  it("classifies forge authentication errors without contacting a forge", () => {
    const error = new GitHubAuthenticationError({ stderr: "sign in required" });
    expect(isForgeAuthError(error)).toBe(true);
    expect(forgeAuthStateFromError(error)).toBe("unauthenticated");
    expect(forgeAuthStateFromError(new Error("ordinary git failure"))).toBe("unauthenticated");
  });
});
