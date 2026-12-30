import { readPaseoWorktreeMetadata, readPaseoWorktreeRuntimePort } from "./worktree-metadata.js";
import { isolateTestGitEnv } from "./git-test-env.js";
import { createTestProjectConfigStore } from "../test-utils/project-config-store.js";
import { createTempDirSync } from "../test-utils/temp-dir.js";
import { beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BranchAlreadyCheckedOutError,
  createWorktree,
  deletePaseoWorktree,
  deriveWorktreeProjectHash,
  getScriptConfigs,
  getWorktreeSetupCommands,
  getWorktreeTeardownCommands,
  isPaseoOwnedWorktreeCwd,
  listPaseoWorktrees,
  mapWorkspaceCwdToWorktree,
  mapWorkspaceRelativeCwdToWorktree,
  runWorktreeSetupCommands,
  runWorktreeTeardownCommands,
  resolveWorktreeRuntimeEnv,
  UnknownBranchError,
  InvalidGitBranchNameError,
} from "./worktree.js";

interface RepoFixture {
  root: string;
  repo: string;
  worktreesRoot: string;
}

beforeEach(() => isolateTestGitEnv());

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function createRepository(): RepoFixture {
  const root = createTempDirSync("worktree-laneF70d-");
  const repo = join(root, "repo");
  const worktreesRoot = join(root, "managed-worktrees");
  mkdirSync(repo);
  git(repo, ["init", "-b", "main"]);
  git(repo, ["config", "user.name", "Worktree Lane F70d"]);
  git(repo, ["config", "user.email", "worktree-lane-f70d@example.test"]);
  writeFileSync(join(repo, "tracked.txt"), "base\n");
  git(repo, ["add", "tracked.txt"]);
  git(repo, ["commit", "-m", "base"]);
  return { root, repo, worktreesRoot };
}

describe("worktree lane F70d", () => {
  it("creates, identifies, lists, maps, and deletes a managed branch-off worktree", async () => {
    const fixture = createRepository();
    const projectConfigStore = createTestProjectConfigStore();
    const created = await createWorktree({
      cwd: fixture.repo,
      worktreeSlug: "feature-copy",
      source: { kind: "branch-off", baseBranch: "main", branchName: "feature/copy" },
      worktreesRoot: fixture.worktreesRoot,
    });

    expect(created.branchName).toBe("feature/copy");
    await expect(readPaseoWorktreeMetadata(created.worktreePath)).resolves.toMatchObject({
      baseRefName: "main",
      baseRef: "refs/heads/main",
      changeRequestLookupTarget: { headRef: "feature/copy", localBranchName: "feature/copy" },
    });
    expect(created.worktreePath).toBe(
      join(fixture.worktreesRoot, await deriveWorktreeProjectHash(fixture.repo), "feature-copy"),
    );
    expect(git(created.worktreePath, ["branch", "--show-current"]).trim()).toBe("feature/copy");
    expect(readFileSync(join(created.worktreePath, "tracked.txt"), "utf8")).toBe("base\n");

    const ownership = await isPaseoOwnedWorktreeCwd(join(created.worktreePath, "."), {
      worktreesRoot: fixture.worktreesRoot,
    });
    expect(ownership).toMatchObject({
      allowed: true,
      worktreeRoot: join(fixture.worktreesRoot, await deriveWorktreeProjectHash(fixture.repo)),
      worktreePath: created.worktreePath,
    });
    const listed = await listPaseoWorktrees({
      cwd: fixture.repo,
      worktreesRoot: fixture.worktreesRoot,
    });
    expect(listed).toEqual([
      expect.objectContaining({ path: created.worktreePath, branchName: "feature/copy" }),
    ]);

    const sourceSubdirectory = join(fixture.repo, "nested", "file.txt");
    mkdirSync(join(fixture.repo, "nested"));
    writeFileSync(sourceSubdirectory, "source\n");
    expect(
      mapWorkspaceCwdToWorktree({
        sourceWorktreePath: fixture.repo,
        workspaceCwd: join(fixture.repo, "nested"),
        targetWorktreePath: created.worktreePath,
      }),
    ).toBe(join(created.worktreePath, "nested"));
    expect(
      mapWorkspaceRelativeCwdToWorktree({
        relativeWorkspaceCwd: "nested",
        targetWorktreePath: created.worktreePath,
      }),
    ).toBe(join(created.worktreePath, "nested"));

    await deletePaseoWorktree({
      cwd: fixture.repo,
      worktreePath: created.worktreePath,
      worktreesRoot: fixture.worktreesRoot,
      teardownCwds: [],
      projectConfigStore,
    });
    expect(existsSync(created.worktreePath)).toBe(false);
    expect(
      git(fixture.repo, ["worktree", "list", "--porcelain"])
        .split("\n")
        .some((line) => line.includes("feature/copy")),
    ).toBe(false);
  });

  it("rejects invalid and unavailable branch sources without leaving managed directories", async () => {
    const fixture = createRepository();
    await expect(
      createWorktree({
        cwd: fixture.repo,
        worktreeSlug: "invalid",
        source: { kind: "branch-off", baseBranch: "main", branchName: "bad..name" },
        worktreesRoot: fixture.worktreesRoot,
      }),
    ).rejects.toBeInstanceOf(InvalidGitBranchNameError);
    await expect(
      createWorktree({
        cwd: fixture.repo,
        worktreeSlug: "missing",
        source: { kind: "checkout-branch", branchName: "missing/branch" },
        worktreesRoot: fixture.worktreesRoot,
      }),
    ).rejects.toBeInstanceOf(UnknownBranchError);
    await expect(
      createWorktree({
        cwd: fixture.repo,
        worktreeSlug: "main-copy",
        source: { kind: "restore", branchName: "main", baseRef: "main" },
        worktreesRoot: fixture.worktreesRoot,
      }),
    ).rejects.toBeInstanceOf(BranchAlreadyCheckedOutError);
    expect(existsSync(fixture.worktreesRoot)).toBe(false);
  });

  it("runs lifecycle commands with runtime environment, streams progress, and cleans teardown output", async () => {
    const fixture = createRepository();
    const projectConfigStore = createTestProjectConfigStore();
    const nodeCommand = JSON.stringify(process.execPath);
    const setupScript = `${nodeCommand} -e ${JSON.stringify("require('fs').writeFileSync('setup-marker.txt', process.env.PASEO_BRANCH_NAME + ':' + process.env.PASEO_WORKTREE_PATH)")}`;
    const teardownScript = `${nodeCommand} -e ${JSON.stringify("require('fs').writeFileSync('teardown-marker.txt', process.env.PASEO_BRANCH_NAME)")}`;
    writeFileSync(
      join(fixture.repo, "paseo.json"),
      JSON.stringify({
        worktree: {
          setup: [setupScript],
          teardown: [teardownScript],
          terminals: [{ name: "Shell", command: "npm run dev" }],
        },
        scripts: {
          serve: { type: "service", command: "npm run serve", port: 4567 },
          plain: { command: "npm run plain" },
        },
      }),
    );
    git(fixture.repo, ["add", "paseo.json"]);
    git(fixture.repo, ["commit", "-m", "worktree config"]);

    const created = await createWorktree({
      cwd: fixture.repo,
      worktreeSlug: "lifecycle",
      source: { kind: "branch-off", baseBranch: "main", branchName: "feature/lifecycle" },
      worktreesRoot: fixture.worktreesRoot,
    });
    const runtimeEnv = await resolveWorktreeRuntimeEnv({
      worktreePath: created.worktreePath,
      branchName: created.branchName,
      repoRootPath: fixture.repo,
    });
    expect(runtimeEnv).toMatchObject({
      PASEO_SOURCE_CHECKOUT_PATH: fixture.repo,
      PASEO_ROOT_PATH: fixture.repo,
      PASEO_WORKTREE_PATH: created.worktreePath,
      PASEO_BRANCH_NAME: "feature/lifecycle",
    });
    expect(Number(runtimeEnv.PASEO_WORKTREE_PORT)).toBeGreaterThan(0);
    await expect(readPaseoWorktreeRuntimePort(created.worktreePath)).resolves.toBe(
      Number(runtimeEnv.PASEO_WORKTREE_PORT),
    );

    const events: string[] = [];
    const setupResults = await runWorktreeSetupCommands({
      worktreePath: created.worktreePath,
      branchName: created.branchName,
      repoRootPath: fixture.repo,
      runtimeEnv,
      projectConfigStore,
      onEvent: (event) => {
        events.push(event.type);
      },
    });
    expect(setupResults).toMatchObject([
      { command: setupScript, cwd: created.worktreePath, exitCode: 0, stdout: "", stderr: "" },
    ]);
    expect(events).toEqual(["command_started", "command_completed"]);
    expect(readFileSync(join(created.worktreePath, "setup-marker.txt"), "utf8")).toBe(
      "feature/lifecycle:" + created.worktreePath,
    );

    await expect(
      getWorktreeSetupCommands({ repoRoot: created.worktreePath, projectConfigStore }),
    ).resolves.toEqual([setupScript]);
    await expect(
      getWorktreeTeardownCommands({ repoRoot: created.worktreePath, projectConfigStore }),
    ).resolves.toEqual([teardownScript]);
    const teardownResults = await runWorktreeTeardownCommands({
      worktreePath: created.worktreePath,
      projectConfigStore,
    });
    expect(teardownResults).toMatchObject([{ command: teardownScript, exitCode: 0 }]);
    expect(readFileSync(join(created.worktreePath, "teardown-marker.txt"), "utf8")).toBe(
      "feature/lifecycle",
    );

    const config = await projectConfigStore.read(created.worktreePath);
    expect(config.ok).toBe(true);
    if (!config.ok) throw config.error;
    const scripts = getScriptConfigs(config.config);
    expect(scripts.get("serve")).toEqual({
      type: "service",
      command: "npm run serve",
      port: 4567,
    });
    expect(scripts.get("plain")).toEqual({ command: "npm run plain" });
  });

  it("rejects unsafe workspace mappings and refuses deletion outside managed roots", async () => {
    const fixture = createRepository();
    const outside = join(fixture.root, "outside");
    mkdirSync(outside);
    expect(() =>
      mapWorkspaceCwdToWorktree({
        sourceWorktreePath: fixture.repo,
        workspaceCwd: outside,
        targetWorktreePath: join(fixture.worktreesRoot, "target"),
      }),
    ).toThrow("outside its source worktree");
    expect(() =>
      mapWorkspaceRelativeCwdToWorktree({
        relativeWorkspaceCwd: "../../escape",
        targetWorktreePath: join(fixture.worktreesRoot, "target"),
      }),
    ).toThrow("escapes its target worktree");
    await expect(
      deletePaseoWorktree({
        cwd: fixture.repo,
        worktreePath: outside,
        worktreesRoot: fixture.worktreesRoot,
        teardownCwds: [],
      }),
    ).rejects.toThrow("Refusing to delete non-Paseo worktree");
    const ownership = await isPaseoOwnedWorktreeCwd(outside, {
      worktreesRoot: fixture.worktreesRoot,
    });
    expect(ownership.allowed).toBe(false);
    expect(existsSync(outside)).toBe(true);
  });
});
