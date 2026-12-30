import { createTempDir, removeTempDir } from "../test-utils/temp-dir.js";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";
import {
  FileBackedProjectRegistry,
  FileBackedWorkspaceRegistry,
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
} from "./workspace-registry.js";
import { WorkspaceGitServiceImpl } from "./workspace-git-service.js";
import { WorkspaceReconciliationService } from "./workspace-reconciliation-service.js";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";

const roots: string[] = [];

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function createRepository(): Promise<string> {
  const root = await createTempDir("paseo-reconcile-b70f-");
  roots.push(root);
  git(root, ["init", "-b", "main"]);
  git(root, ["config", "user.name", "Reconcile B70f"]);
  git(root, ["config", "user.email", "reconcile-b70f@example.invalid"]);
  await writeFile(path.join(root, "README.md"), "fixture\n");
  git(root, ["add", "README.md"]);
  git(root, ["-c", "commit.gpgsign=false", "commit", "-m", "initial"]);
  git(root, ["switch", "-c", "feature/reconciled"]);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeTempDir(root)));
});

describe("workspace reconciliation lane B70f", () => {
  test("reconciles real Git metadata and archives only a missing workspace", async () => {
    const repository = await createRepository();
    const home = await createTempDir("paseo-reconcile-home-b70f-");
    roots.push(home);
    const projects = new FileBackedProjectRegistry(
      path.join(home, "projects.json"),
      pino({ level: "silent" }),
    );
    const workspaces = new FileBackedWorkspaceRegistry(
      path.join(home, "workspaces.json"),
      pino({ level: "silent" }),
    );
    const timestamp = "2026-12-28T00:00:00.000Z";
    await projects.upsert(
      createPersistedProjectRecord({
        projectId: "project-lane",
        rootPath: repository,
        kind: "non_git",
        displayName: "fixture",
        createdAt: timestamp,
        updatedAt: timestamp,
      }),
    );
    await workspaces.upsert(
      createPersistedWorkspaceRecord({
        workspaceId: "workspace-live",
        projectId: "project-lane",
        cwd: repository,
        kind: "directory",
        displayName: "fixture",
        branch: null,
        createdAt: timestamp,
        updatedAt: timestamp,
      }),
    );
    await workspaces.upsert(
      createPersistedWorkspaceRecord({
        workspaceId: "workspace-missing",
        projectId: "project-lane",
        cwd: path.join(repository, "missing-workspace"),
        kind: "directory",
        displayName: "missing",
        createdAt: timestamp,
        updatedAt: timestamp,
      }),
    );
    const gitService = new WorkspaceGitServiceImpl({
      logger: pino({ level: "silent" }),
      paseoHome: path.join(home, "git-home"),
    });
    const archived: string[] = [];
    const changes: unknown[] = [];
    const service = new WorkspaceReconciliationService({
      projectRegistry: projects,
      workspaceRegistry: workspaces,
      workspaceGitService: gitService,
      logger: pino({ level: "silent" }),
      onWorkspaceArchived: (workspaceId) => {
        archived.push(workspaceId);
      },
      onChanges: (nextChanges) => {
        changes.push(nextChanges);
      },
    });

    try {
      const result = await service.runOnce();
      expect(result.changesApplied).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "workspace_archived",
            workspaceId: "workspace-missing",
            reason: "directory_missing",
          }),
          expect.objectContaining({
            kind: "workspace_updated",
            workspaceId: "workspace-live",
            fields: expect.objectContaining({ branch: "feature/reconciled" }),
          }),
        ]),
      );
      expect(archived).toEqual(["workspace-missing"]);
      expect(changes).toHaveLength(1);
      expect(await projects.get("project-lane")).toMatchObject({ kind: "git" });
      expect(await workspaces.get("workspace-live")).toMatchObject({
        archivedAt: null,
        branch: "feature/reconciled",
        kind: "local_checkout",
      });
      const archivedWorkspace = await workspaces.get("workspace-missing");
      if (!archivedWorkspace) throw new Error("Archived workspace was not persisted");
      expect(archivedWorkspace.archivedAt).not.toBeNull();
    } finally {
      service.dispose();
      await gitService.dispose();
    }
  });
});
