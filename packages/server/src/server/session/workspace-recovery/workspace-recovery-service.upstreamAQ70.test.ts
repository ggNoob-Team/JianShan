import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, test } from "vitest";

import { createTempDir } from "../../../test-utils/temp-dir.js";
import {
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
  type PersistedProjectRecord,
  type PersistedWorkspaceRecord,
} from "../../workspace-registry.js";
import { createWorkspaceRecoveryService } from "./workspace-recovery-service.js";

const NOW = "2026-12-29T00:00:00.000Z";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function createProject(rootPath: string): PersistedProjectRecord {
  return createPersistedProjectRecord({
    projectId: "project-aq70",
    rootPath,
    kind: "git",
    displayName: "AQ recovery project",
    createdAt: NOW,
    updatedAt: NOW,
  });
}

function createWorkspace(input: {
  cwd: string;
  mainRepoRoot: string;
  worktreeRoot: string;
}): PersistedWorkspaceRecord {
  const record = createPersistedWorkspaceRecord({
    workspaceId: "workspace-aq70",
    projectId: "project-aq70",
    cwd: input.cwd,
    kind: "worktree",
    displayName: "AQ recovery workspace",
    title: "AQ recovery",
    branch: "feature/recovery",
    worktreeRoot: input.worktreeRoot,
    isPaseoOwnedWorktree: true,
    mainRepoRoot: input.mainRepoRoot,
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: NOW,
  });
  return { ...record, head: "refs/heads/feature/recovery" };
}

async function createFixture(options?: { includeAppDirectory?: boolean }) {
  const tempDir = await createTempDir("paseo-workspace-recovery-upstreamAQ70-");
  const repoRoot = join(tempDir, "repo");
  const paseoHome = join(tempDir, "paseo-home");
  const worktreesRoot = join(tempDir, "worktrees");
  mkdirSync(repoRoot, { recursive: true });
  git(repoRoot, ["init", "-b", "main"]);
  git(repoRoot, ["config", "user.name", "Paseo Test"]);
  git(repoRoot, ["config", "user.email", "test@example.com"]);
  writeFileSync(join(repoRoot, "README.md"), "main\n");
  git(repoRoot, ["add", "README.md"]);
  git(repoRoot, ["commit", "-m", "initial"]);
  git(repoRoot, ["checkout", "-b", "feature/recovery"]);
  if (options?.includeAppDirectory !== false) {
    mkdirSync(join(repoRoot, "packages", "app"), { recursive: true });
    writeFileSync(join(repoRoot, "packages", "app", "recovered.txt"), "recovered\n");
    git(repoRoot, ["add", "packages/app/recovered.txt"]);
    git(repoRoot, ["commit", "-m", "add recovery app"]);
  }
  git(repoRoot, ["checkout", "main"]);

  const worktreeRoot = join(worktreesRoot, "feature-recovery");
  const workspace = createWorkspace({
    cwd: join(worktreeRoot, "packages", "app"),
    mainRepoRoot: repoRoot,
    worktreeRoot,
  });
  const project = createProject(repoRoot);
  let currentWorkspace = workspace;
  const unarchived: PersistedWorkspaceRecord[] = [];
  const synced: Array<{
    worktreeRoot: string;
    worktreeManagerPluginId: string | null;
    excludeWorkspaceId: string;
  }> = [];
  const service = createWorkspaceRecoveryService({
    paseoHome,
    worktreesRoot,
    getWorkspace: async (workspaceId) =>
      currentWorkspace.workspaceId === workspaceId ? currentWorkspace : null,
    getProject: async (projectId) => (project.projectId === projectId ? project : null),
    isDirectory: async (path) => existsSync(path) && statSync(path).isDirectory(),
    unarchiveWorkspace: async (record) => {
      unarchived.push(record);
      currentWorkspace = { ...record, archivedAt: null };
    },
    syncCheckoutWorktreeManager: async (input) => {
      synced.push(input);
    },
  });
  return {
    repoRoot,
    service,
    workspace,
    worktreeRoot,
    unarchived,
    synced,
  };
}

describe("workspace recovery upstream AQ70", () => {
  test("restores the persisted branch into its owned worktree and unarchives only after validation", async () => {
    const fixture = await createFixture();

    await expect(fixture.service.restore(fixture.workspace.workspaceId)).resolves.toEqual({
      workspaceId: fixture.workspace.workspaceId,
      action: "restore",
    });

    expect(fixture.unarchived).toHaveLength(1);
    expect(fixture.unarchived[0]).toEqual(fixture.workspace);
    expect(fixture.synced).toEqual([
      {
        worktreeRoot: fixture.worktreeRoot,
        worktreeManagerPluginId: null,
        excludeWorkspaceId: fixture.workspace.workspaceId,
      },
    ]);
    expect(readFileSync(join(fixture.workspace.cwd, "recovered.txt"), "utf8")).toBe("recovered\n");
    expect(git(fixture.workspace.cwd, ["branch", "--show-current"])).toBe("feature/recovery\n");
    expect(git(fixture.repoRoot, ["worktree", "list", "--porcelain"])).toContain(
      `worktree ${fixture.worktreeRoot}`,
    );
  });

  test("rolls back a failed exact-subdirectory restore so a later retry can reuse the owned path", async () => {
    const fixture = await createFixture({ includeAppDirectory: false });

    await expect(fixture.service.restore(fixture.workspace.workspaceId)).rejects.toThrow(
      "Selected project directory is missing from the recreated worktree",
    );
    expect(existsSync(fixture.worktreeRoot)).toBe(false);
    expect(git(fixture.repoRoot, ["worktree", "list", "--porcelain"])).not.toContain(
      fixture.worktreeRoot,
    );
    expect(fixture.unarchived).toEqual([]);
    expect(fixture.synced).toEqual([]);

    git(fixture.repoRoot, ["checkout", "feature/recovery"]);
    mkdirSync(join(fixture.repoRoot, "packages", "app"), { recursive: true });
    writeFileSync(join(fixture.repoRoot, "packages", "app", "recovered.txt"), "retry\n");
    git(fixture.repoRoot, ["add", "packages/app/recovered.txt"]);
    git(fixture.repoRoot, ["commit", "-m", "add retry directory"]);
    git(fixture.repoRoot, ["checkout", "main"]);

    await expect(fixture.service.restore(fixture.workspace.workspaceId)).resolves.toEqual({
      workspaceId: fixture.workspace.workspaceId,
      action: "restore",
    });
    expect(readFileSync(join(fixture.workspace.cwd, "recovered.txt"), "utf8")).toBe("retry\n");
    expect(fixture.unarchived).toHaveLength(1);
    expect(fixture.synced).toHaveLength(1);
  });

  test("rejects a workspace cwd outside its recorded worktree and releases the newly created checkout", async () => {
    const fixture = await createFixture();
    const outsideRoot = join(fixture.worktreeRoot, "..", "outside");
    mkdirSync(outsideRoot, { recursive: true });
    const outsideWorkspace = {
      ...fixture.workspace,
      cwd: join(outsideRoot, "app"),
    };

    const service = createWorkspaceRecoveryService({
      paseoHome: join(fixture.worktreeRoot, "..", "paseo-home"),
      worktreesRoot: join(fixture.worktreeRoot, ".."),
      getWorkspace: async (workspaceId) =>
        workspaceId === outsideWorkspace.workspaceId ? outsideWorkspace : null,
      getProject: async () => createProject(fixture.repoRoot),
      isDirectory: async (path) => existsSync(path) && statSync(path).isDirectory(),
      unarchiveWorkspace: async () => {
        throw new Error("unarchive must not run for an unowned cwd");
      },
    });

    await expect(service.restore(outsideWorkspace.workspaceId)).rejects.toThrow(
      "Workspace cwd is outside its source worktree",
    );
    expect(existsSync(fixture.worktreeRoot)).toBe(false);
    expect(existsSync(outsideWorkspace.cwd)).toBe(false);
    expect(git(fixture.repoRoot, ["worktree", "list", "--porcelain"])).not.toContain(
      fixture.worktreeRoot,
    );
  });
});
