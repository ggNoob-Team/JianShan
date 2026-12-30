import { isolateTestGitEnv } from "./git-test-env.js";
import { createTestProjectConfigStore } from "../test-utils/project-config-store.js";
import { createTempDirSync } from "../test-utils/temp-dir.js";
import { beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createWorktree,
  deletePaseoWorktree,
  getWorktreeTerminalSpecs,
  isPaseoOwnedWorktreeCwd,
  rollbackCreatedPaseoWorktree,
  runWorktreeSetupCommands,
  runWorktreeTeardownCommands,
} from "./worktree.js";

beforeEach(() => isolateTestGitEnv());

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function repository(): { root: string; repo: string; managed: string } {
  const root = createTempDirSync("worktree-laneF70i-");
  const repo = join(root, "repo");
  const managed = join(root, "managed");
  mkdirSync(repo);
  git(repo, ["init", "-b", "main"]);
  git(repo, ["config", "user.name", "F70i"]);
  git(repo, ["config", "user.email", "f70i@example.test"]);
  writeFileSync(join(repo, "file.txt"), "base\n");
  git(repo, ["add", "file.txt"]);
  git(repo, ["commit", "-m", "base"]);
  return { root, repo, managed };
}

describe("worktree lane F70i", () => {
  it("runs a failing setup, preserves results, then succeeds after the config is repaired", async () => {
    const fixture = repository();
    const projectConfigStore = createTestProjectConfigStore();
    const failingSetup = "node -e \"process.stderr.write('setup failed'); process.exit(7)\"";
    writeFileSync(
      join(fixture.repo, "paseo.json"),
      JSON.stringify({ worktree: { setup: [failingSetup] } }),
    );
    git(fixture.repo, ["add", "paseo.json"]);
    git(fixture.repo, ["commit", "-m", "failing setup"]);
    const created = await createWorktree({
      cwd: fixture.repo,
      worktreeSlug: "repair",
      source: { kind: "branch-off", baseBranch: "main", branchName: "feature/repair" },
      worktreesRoot: fixture.managed,
    });

    await expect(
      runWorktreeSetupCommands({
        worktreePath: created.worktreePath,
        branchName: created.branchName,
        repoRootPath: fixture.repo,
        projectConfigStore,
      }),
    ).rejects.toMatchObject({
      name: "WorktreeSetupError",
      results: [
        {
          command: failingSetup,
          cwd: created.worktreePath,
          stdout: "",
          stderr: "setup failed",
          exitCode: 7,
          durationMs: expect.any(Number),
        },
      ],
    });

    writeFileSync(
      join(created.worktreePath, "paseo.json"),
      JSON.stringify({
        worktree: { setup: ["node -e \"require('fs').writeFileSync('setup.ok','yes')\""] },
      }),
    );
    const results = await runWorktreeSetupCommands({
      worktreePath: created.worktreePath,
      branchName: created.branchName,
      repoRootPath: fixture.repo,
      projectConfigStore,
    });
    expect(results).toMatchObject([{ exitCode: 0, stdout: "", stderr: "" }]);
    expect(readFileSync(join(created.worktreePath, "setup.ok"), "utf8")).toBe("yes");
    await deletePaseoWorktree({
      cwd: fixture.repo,
      worktreePath: created.worktreePath,
      worktreesRoot: fixture.managed,
      teardownCwds: [],
      projectConfigStore,
    });
  });

  it("reports teardown failures and removes a managed worktree through rollback", async () => {
    const fixture = repository();
    const projectConfigStore = createTestProjectConfigStore();
    const failingTeardown = "node -e \"process.stderr.write('teardown failed'); process.exit(9)\"";
    writeFileSync(
      join(fixture.repo, "paseo.json"),
      JSON.stringify({ worktree: { teardown: [failingTeardown] } }),
    );
    git(fixture.repo, ["add", "paseo.json"]);
    git(fixture.repo, ["commit", "-m", "failing teardown"]);
    const created = await createWorktree({
      cwd: fixture.repo,
      worktreeSlug: "cleanup",
      source: { kind: "branch-off", baseBranch: "main", branchName: "feature/cleanup" },
      worktreesRoot: fixture.managed,
    });
    await expect(
      runWorktreeTeardownCommands({ worktreePath: created.worktreePath, projectConfigStore }),
    ).rejects.toMatchObject({
      name: "WorktreeTeardownError",
      results: [
        {
          command: failingTeardown,
          cwd: created.worktreePath,
          stdout: "",
          stderr: "teardown failed",
          exitCode: 9,
          durationMs: expect.any(Number),
        },
      ],
    });
    const cause = new Error("create follow-up failed");
    const rollback = {
      cwd: fixture.repo,
      worktreePath: created.worktreePath,
      worktreesBaseRoot: fixture.managed,
      projectConfigStore,
    };
    await expect(rollbackCreatedPaseoWorktree(rollback, cause)).rejects.toMatchObject({
      cause,
      message: expect.stringContaining("create follow-up failed; rollback also failed:"),
      cleanupError: {
        name: "WorktreeTeardownError",
        results: [{ exitCode: 9, stderr: "teardown failed", command: failingTeardown }],
      },
    });
    expect(readFileSync(join(created.worktreePath, "file.txt"), "utf8")).toBe("base\n");
    writeFileSync(join(created.worktreePath, "paseo.json"), JSON.stringify({ worktree: {} }));
    await expect(rollbackCreatedPaseoWorktree(rollback, cause)).rejects.toBe(cause);
    expect(existsSync(created.worktreePath)).toBe(false);
    expect(git(fixture.repo, ["worktree", "list", "--porcelain"])).not.toContain(
      "refs/heads/feature/cleanup",
    );
  });

  it("identifies checkout ownership and preserves validated terminal specs", async () => {
    const fixture = repository();
    const projectConfigStore = createTestProjectConfigStore();
    writeFileSync(
      join(fixture.repo, "paseo.json"),
      JSON.stringify({
        worktree: {
          terminals: [
            { name: "  Shell  ", command: " npm run dev " },
            { name: "", command: "" },
            { name: "bad", command: 7 },
          ],
        },
      }),
    );
    git(fixture.repo, ["add", "paseo.json"]);
    git(fixture.repo, ["commit", "-m", "terminal specs"]);
    const created = await createWorktree({
      cwd: fixture.repo,
      worktreeSlug: "owned",
      source: { kind: "branch-off", baseBranch: "main", branchName: "feature/owned" },
      worktreesRoot: fixture.managed,
    });
    const nested = join(created.worktreePath, "nested");
    mkdirSync(nested);
    const ownership = await isPaseoOwnedWorktreeCwd(nested, { worktreesRoot: fixture.managed });
    expect(ownership).toMatchObject({ allowed: true, worktreePath: created.worktreePath });
    await expect(
      getWorktreeTerminalSpecs({ repoRoot: created.worktreePath, projectConfigStore }),
    ).resolves.toEqual([{ name: "Shell", command: "npm run dev" }]);
    await expect(projectConfigStore.read(created.worktreePath)).resolves.toMatchObject({
      ok: true,
      config: {
        worktree: {
          terminals: [
            { name: "  Shell  ", command: " npm run dev " },
            { name: "", command: "" },
            { name: "bad", command: 7 },
          ],
        },
      },
    });
    await deletePaseoWorktree({
      cwd: fixture.repo,
      worktreePath: created.worktreePath,
      worktreesRoot: fixture.managed,
      teardownCwds: [],
      projectConfigStore,
    });
  });
});
