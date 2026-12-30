import { createTempDirSync, removeTempDirSync } from "../test-utils/temp-dir.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkoutResolvedBranch,
  commitAll,
  listBranchSuggestions,
  pullCurrentBranch,
  pushCurrentBranch,
  resolveBranchCheckout,
} from "./checkout-git.js";

import { resolveRepositoryDefaultBranch } from "./worktree-base-ref.js";
import { isolateTestGitEnv } from "./git-test-env.js";

beforeEach(() => isolateTestGitEnv());

interface RepositoryFixture {
  tempDir: string;
  repoDir: string;
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function commit(cwd: string, message: string): void {
  git(cwd, ["commit", "-m", message]);
}

function configureRepository(cwd: string): void {
  git(cwd, ["config", "--local", "user.name", "Checkout Flow Test"]);
  git(cwd, ["config", "--local", "user.email", "checkout-flow@example.test"]);
  git(cwd, ["config", "--local", "commit.gpgSign", "false"]);
  git(cwd, ["config", "--local", "core.autocrlf", "false"]);
}

function createRepository(defaultBranch = "main"): RepositoryFixture {
  const tempDir = createTempDirSync("checkout-git-flows-", { cleanup: "manual" });
  const repoDir = join(tempDir, "repo");
  try {
    git(tempDir, ["init", "-b", defaultBranch, repoDir]);
    configureRepository(repoDir);
    writeFileSync(join(repoDir, "README.md"), "initial\n");
    git(repoDir, ["add", "README.md"]);
    commit(repoDir, "initial commit");
    return { tempDir, repoDir };
  } catch (error) {
    removeTempDirSync(tempDir);
    throw error;
  }
}

function createBareOrigin(fixture: RepositoryFixture): string {
  const remoteDir = join(fixture.tempDir, "origin.git");
  git(fixture.tempDir, ["init", "--bare", "-b", "main", remoteDir]);
  git(fixture.repoDir, ["remote", "add", "origin", remoteDir]);
  git(fixture.repoDir, ["push", "-u", "origin", "main"]);
  return remoteDir;
}

function cloneRepository(remoteDir: string, fixture: RepositoryFixture, name: string): string {
  const cloneDir = join(fixture.tempDir, name);
  git(fixture.tempDir, ["clone", remoteDir, cloneDir]);
  configureRepository(cloneDir);
  return cloneDir;
}

describe("checkout-git branch and remote flows", () => {
  let fixture: RepositoryFixture;

  beforeEach(() => {
    fixture = createRepository();
  });

  afterEach(() => {
    if (fixture) {
      removeTempDirSync(fixture.tempDir);
    }
  });

  it("rejects padded refs and preserves the exact local branch spelling", async () => {
    git(fixture.repoDir, ["branch", "Feature/Local"]);

    await expect(resolveBranchCheckout(fixture.repoDir, "  Feature/Local  ")).rejects.toThrow(
      "Invalid branch:   Feature/Local  ",
    );
    await expect(resolveBranchCheckout(fixture.repoDir, "Feature/Local")).resolves.toEqual({
      kind: "local",
      name: "Feature/Local",
    });
  });

  it("classifies an origin-only branch and preserves the remote tracking ref", async () => {
    const remoteDir = createBareOrigin(fixture);
    const cloneDir = cloneRepository(remoteDir, fixture, "contributor");
    git(cloneDir, ["checkout", "-b", "remote-only"]);
    writeFileSync(join(cloneDir, "remote.txt"), "remote branch\n");
    git(cloneDir, ["add", "remote.txt"]);
    commit(cloneDir, "publish remote-only branch");
    git(cloneDir, ["push", "origin", "HEAD:refs/heads/remote-only"]);
    git(fixture.repoDir, ["fetch", "origin"]);

    await expect(resolveBranchCheckout(fixture.repoDir, "remote-only")).resolves.toEqual({
      kind: "remote-only",
      name: "remote-only",
      remoteRef: "origin/remote-only",
    });
  });

  it("distinguishes invalid branch names from absent branches", async () => {
    await expect(resolveBranchCheckout(fixture.repoDir, "../outside")).rejects.toThrow(
      "Invalid branch: ../outside",
    );
    await expect(resolveBranchCheckout(fixture.repoDir, "missing-branch")).resolves.toEqual({
      kind: "not-found",
    });
  });

  it("switches to an already checked out local branch without creating a branch", async () => {
    git(fixture.repoDir, ["branch", "feature/local"]);
    const resolution = await resolveBranchCheckout(fixture.repoDir, "feature/local");

    await expect(
      checkoutResolvedBranch({
        cwd: fixture.repoDir,
        resolution,
        requestedBranch: "feature/local",
      }),
    ).resolves.toEqual({ source: "local" });
    expect(git(fixture.repoDir, ["branch", "--show-current"]).trim()).toBe("feature/local");
    expect(git(fixture.repoDir, ["branch", "--list", "feature/local"]).trim()).toContain(
      "feature/local",
    );
  });

  it("creates a local tracking branch from an origin-only resolution", async () => {
    const remoteDir = createBareOrigin(fixture);
    const cloneDir = cloneRepository(remoteDir, fixture, "contributor");
    git(cloneDir, ["checkout", "-b", "remote-only"]);
    writeFileSync(join(cloneDir, "remote.txt"), "remote branch\n");
    git(cloneDir, ["add", "remote.txt"]);
    commit(cloneDir, "publish remote-only branch");
    git(cloneDir, ["push", "origin", "HEAD:refs/heads/remote-only"]);
    git(fixture.repoDir, ["fetch", "origin"]);

    const resolution = await resolveBranchCheckout(fixture.repoDir, "remote-only");
    await expect(
      checkoutResolvedBranch({ cwd: fixture.repoDir, resolution, requestedBranch: "remote-only" }),
    ).resolves.toEqual({ source: "remote" });

    expect(git(fixture.repoDir, ["branch", "--show-current"]).trim()).toBe("remote-only");
    expect(
      git(fixture.repoDir, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).trim(),
    ).toBe("origin/remote-only");
    expect(readFileSync(join(fixture.repoDir, "remote.txt"), "utf8")).toBe("remote branch\n");
  });

  it("throws the requested branch in a not-found checkout error", async () => {
    await expect(
      checkoutResolvedBranch({
        cwd: fixture.repoDir,
        resolution: { kind: "not-found" },
        requestedBranch: "missing/branch",
      }),
    ).rejects.toThrow("Branch not found: missing/branch");
  });

  it("ranks branch suggestions by query and reports local divergence", async () => {
    const remoteDir = createBareOrigin(fixture);
    git(fixture.repoDir, ["checkout", "-b", "feature/flow"]);
    writeFileSync(join(fixture.repoDir, "local.txt"), "local 1\n");
    git(fixture.repoDir, ["add", "local.txt"]);
    commit(fixture.repoDir, "local feature commit");
    git(fixture.repoDir, ["push", "-u", "origin", "feature/flow"]);

    const cloneDir = cloneRepository(remoteDir, fixture, "remote-writer");
    git(cloneDir, ["checkout", "feature/flow"]);
    writeFileSync(join(cloneDir, "remote.txt"), "remote 1\n");
    git(cloneDir, ["add", "remote.txt"]);
    commit(cloneDir, "remote feature commit");
    git(cloneDir, ["push", "origin", "feature/flow"]);

    writeFileSync(join(fixture.repoDir, "local-2.txt"), "local 2\n");
    git(fixture.repoDir, ["add", "local-2.txt"]);
    commit(fixture.repoDir, "second local feature commit");
    git(fixture.repoDir, ["fetch", "origin"]);

    await expect(
      listBranchSuggestions(fixture.repoDir, { query: "  FLOW ", limit: 1 }),
    ).resolves.toEqual([
      expect.objectContaining({
        name: "feature/flow",
        hasLocal: true,
        hasRemote: true,
        localAhead: 1,
        localBehind: 1,
      }),
    ]);
  });

  it("prefers the configured origin HEAD branch over local main", async () => {
    createBareOrigin(fixture);
    git(fixture.repoDir, ["push", "origin", "main:refs/heads/release"]);
    git(fixture.repoDir, [
      "symbolic-ref",
      "refs/remotes/origin/HEAD",
      "refs/remotes/origin/release",
    ]);

    await expect(resolveRepositoryDefaultBranch(fixture.repoDir)).resolves.toBe("release");
  });

  it("falls back to main then master when origin HEAD is unavailable", async () => {
    await expect(resolveRepositoryDefaultBranch(fixture.repoDir)).resolves.toBe("main");

    const masterFixture = createRepository("master");
    try {
      await expect(resolveRepositoryDefaultBranch(masterFixture.repoDir)).resolves.toBe("master");
    } finally {
      removeTempDirSync(masterFixture.tempDir);
    }
  });

  it("commits and pushes a branch through a local bare origin without network", async () => {
    const remoteDir = createBareOrigin(fixture);
    git(fixture.repoDir, ["checkout", "-b", "feature/publish"]);
    writeFileSync(join(fixture.repoDir, "published.txt"), "published\n");
    git(fixture.repoDir, ["add", "published.txt"]);
    await commitAll(fixture.repoDir, "publish local feature");
    await pushCurrentBranch(fixture.repoDir);

    expect(git(fixture.repoDir, ["log", "-1", "--pretty=%s"]).trim()).toBe("publish local feature");
    expect(
      git(fixture.tempDir, [
        "--git-dir",
        remoteDir,
        "rev-parse",
        "refs/heads/feature/publish",
      ]).trim(),
    ).toBe(git(fixture.repoDir, ["rev-parse", "HEAD"]).trim());
  });

  it("rejects push and pull when origin is absent", async () => {
    await expect(pushCurrentBranch(fixture.repoDir)).rejects.toThrow(
      "Remote 'origin' is not configured.",
    );
    await expect(pullCurrentBranch(fixture.repoDir)).rejects.toThrow(
      /Git command failed: git pull .*\nThere is no tracking information for the current branch\./,
    );
  });
});
