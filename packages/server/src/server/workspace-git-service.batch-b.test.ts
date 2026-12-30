import { createTempDirSync, removeTempDirSync } from "../test-utils/temp-dir.js";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";
import { WorkspaceGitServiceImpl } from "./workspace-git-service.js";

const temporaryDirectories: string[] = [];

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function createRepository(): string {
  const root = createTempDirSync("paseo-workspace-git-batch-b-");
  temporaryDirectories.push(root);
  const repository = path.join(root, "repo");
  mkdirSync(repository);
  git(repository, ["init", "--initial-branch=main"]);
  git(repository, [
    "-c",
    "user.name=Workspace Git Test",
    "-c",
    "user.email=workspace-git-test@example.invalid",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "--allow-empty",
    "-m",
    "Initial",
  ]);
  return repository;
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    removeTempDirSync(directory);
  }
});

describe("workspace git service real repository behavior", () => {
  test("reads checkout identity and local branch state from an isolated repository", async () => {
    const repository = createRepository();
    git(repository, ["branch", "feature/demo"]);
    const service = new WorkspaceGitServiceImpl({
      logger: pino({ level: "silent" }),
      paseoHome: path.join(repository, ".paseo-home"),
    });

    try {
      await expect(service.getCheckout(repository)).resolves.toEqual({
        cwd: repository,
        isGit: true,
        currentBranch: "main",
        remoteUrl: null,
        worktreeRoot: repository,
        isPaseoOwnedWorktree: false,
        mainRepoRoot: null,
      });
      await expect(service.hasLocalBranch(repository, "feature/demo")).resolves.toBe(true);
      await expect(service.hasLocalBranch(repository, "missing")).resolves.toBe(false);
      await expect(service.validateBranchRef(repository, " feature/demo ")).rejects.toThrow(
        "Invalid branch:  feature/demo ",
      );
      await expect(service.resolveRepoRoot(repository)).resolves.toBe(repository);
      await expect(service.getProjectSlug(repository)).resolves.toBe("repo");
    } finally {
      await service.dispose();
    }
  });

  test("filters Paseo auto-stashes while preserving parsed branch metadata", async () => {
    const repository = createRepository();
    writeFileSync(path.join(repository, "ordinary.txt"), "ordinary");
    git(repository, ["stash", "push", "-u", "-m", "ordinary stash"]);
    writeFileSync(path.join(repository, "paseo.txt"), "paseo");
    git(repository, ["stash", "push", "-u", "-m", "paseo-auto-stash: feature/demo"]);
    const service = new WorkspaceGitServiceImpl({
      logger: pino({ level: "silent" }),
      paseoHome: path.join(repository, ".paseo-home"),
    });

    try {
      const all = await service.listStashes(repository, { paseoOnly: false });
      const paseoOnly = await service.listStashes(repository, { paseoOnly: true });
      expect(all).toHaveLength(2);
      expect(all.map((entry) => entry.isPaseo)).toEqual([true, false]);
      expect(paseoOnly).toEqual([
        expect.objectContaining({
          message: "On main: paseo-auto-stash: feature/demo",
          branch: "feature/demo",
          isPaseo: true,
        }),
      ]);
    } finally {
      await service.dispose();
    }
  });
});
