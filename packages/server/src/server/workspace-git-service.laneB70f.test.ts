import { createTempDirSync, removeTempDirSync } from "../test-utils/temp-dir.js";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";
import { createGitHubService } from "../services/github-service.js";
import { WorkspaceGitServiceImpl } from "./workspace-git-service.js";

const roots: string[] = [];

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function createRepository(): string {
  const root = createTempDirSync("paseo-workspace-git-b70f-");
  roots.push(root);
  git(root, ["init", "-b", "main"]);
  git(root, ["config", "user.name", "Workspace Git B70f"]);
  git(root, ["config", "user.email", "workspace-git-b70f@example.invalid"]);
  git(root, ["remote", "add", "origin", "https://github.com/offline/repository.git"]);
  writeFileSync(path.join(root, "tracked.txt"), "base\n");
  git(root, ["add", "tracked.txt"]);
  git(root, ["-c", "commit.gpgsign=false", "commit", "-m", "base"]);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) removeTempDirSync(root);
});

describe("workspace git service lane B70f", () => {
  test("uses an injected forge, caches real diffs, and refreshes after forced invalidation", async () => {
    const repository = createRepository();
    writeFileSync(path.join(repository, "tracked.txt"), "first edit\n");
    const forge = {
      ...createGitHubService(),
      isAuthenticated: async () => true,
      getCurrentPullRequestStatus: async () => null,
    };
    const service = new WorkspaceGitServiceImpl({
      logger: pino({ level: "silent" }),
      paseoHome: path.join(path.dirname(repository), "paseo-home"),
      deps: { forgeOverrides: { github: forge } },
    });

    try {
      const snapshot = await service.getSnapshot(repository, {
        includeForge: true,
        force: true,
        reason: "lane-forge",
      });
      expect(snapshot.forge).toMatchObject({
        authState: "authenticated",
        featuresEnabled: true,
        pullRequest: null,
        error: null,
      });

      const first = await service.getCheckoutDiff(repository, {
        mode: "uncommitted",
        includeStructured: true,
      });
      expect(first.diff).toContain("first edit");
      writeFileSync(path.join(repository, "tracked.txt"), "second edit\n");
      const cached = await service.getCheckoutDiff(repository, {
        mode: "uncommitted",
        includeStructured: true,
      });
      expect(cached.diff).toContain("first edit");
      expect(cached.diff).not.toContain("second edit");

      const refreshed = await service.getCheckoutDiff(
        repository,
        { mode: "uncommitted", includeStructured: true },
        { force: true, reason: "lane-edit" },
      );
      expect(refreshed.diff).toContain("second edit");
      expect(refreshed.diff).not.toContain("first edit");
    } finally {
      await service.dispose();
    }
  });

  test("publishes changed snapshots to active listeners and stops after release", async () => {
    const repository = createRepository();
    const service = new WorkspaceGitServiceImpl({
      logger: pino({ level: "silent" }),
      paseoHome: path.join(path.dirname(repository), "paseo-home"),
    });
    const snapshots: Array<{ branch: string | null; dirty: boolean | null }> = [];
    try {
      await service.getSnapshot(repository, { includeForge: false, force: true, reason: "warm" });
      const subscription = service.registerWorkspace({ cwd: repository }, (snapshot) => {
        snapshots.push({
          branch: snapshot.git.currentBranch,
          dirty: snapshot.git.isDirty,
        });
      });
      writeFileSync(path.join(repository, "tracked.txt"), "listener edit\n");
      await service.getSnapshot(repository, {
        force: true,
        includeForge: false,
        reason: "listener-change",
      });
      expect(snapshots).toEqual([{ branch: "main", dirty: true }]);

      subscription.unsubscribe();
      writeFileSync(path.join(repository, "tracked.txt"), "after release\n");
      await service.getSnapshot(repository, {
        force: true,
        includeForge: false,
        reason: "listener-change",
      });
      expect(snapshots).toEqual([{ branch: "main", dirty: true }]);
    } finally {
      await service.dispose();
    }
  });
});
