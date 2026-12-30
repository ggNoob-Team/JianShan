import path from "node:path";
import pino from "pino";
import { describe, expect, test } from "vitest";
import { createTempDir } from "../test-utils/temp-dir.js";
import {
  FileBackedProjectRegistry,
  FileBackedWorkspaceRegistry,
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
} from "./workspace-registry.js";
import { WorkspaceReconciliationService } from "./workspace-reconciliation-service.js";

const timestamp = "2026-12-29T00:00:00.000Z";

async function registries() {
  const home = await createTempDir("paseo-reconciliation-upstream-x70-");
  return {
    home,
    projects: new FileBackedProjectRegistry(
      path.join(home, "projects.json"),
      pino({ level: "silent" }),
    ),
    workspaces: new FileBackedWorkspaceRegistry(
      path.join(home, "workspaces.json"),
      pino({ level: "silent" }),
    ),
  };
}

describe("workspace reconciliation upstream behavior", () => {
  test("merges directory changes and archives only a missing entity under a reachable project", async () => {
    const { projects, workspaces } = await registries();
    const root = await createTempDir("paseo-reconciliation-project-");
    const live = path.join(root, "live");
    const missing = path.join(root, "missing");
    const project = createPersistedProjectRecord({
      projectId: "project-x",
      rootPath: root,
      kind: "non_git",
      displayName: "Project X",
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    await projects.upsert(project);
    await workspaces.upsert(
      createPersistedWorkspaceRecord({
        workspaceId: "workspace-live",
        projectId: project.projectId,
        cwd: live,
        kind: "directory",
        displayName: "Live",
        createdAt: timestamp,
        updatedAt: timestamp,
      }),
    );
    await workspaces.upsert(
      createPersistedWorkspaceRecord({
        workspaceId: "workspace-missing",
        projectId: project.projectId,
        cwd: missing,
        kind: "directory",
        displayName: "Missing",
        createdAt: timestamp,
        updatedAt: timestamp,
      }),
    );
    const service = new WorkspaceReconciliationService({
      projectRegistry: projects,
      workspaceRegistry: workspaces,
      logger: pino({ level: "silent" }),
      inspectDirectory: async (target) =>
        target === root || target === live ? "directory" : "missing",
      onChanges: () => undefined,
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
        ]),
      );
      expect(await workspaces.get("workspace-live")).toMatchObject({ archivedAt: null });
      expect(await workspaces.get("workspace-missing")).toMatchObject({
        archivedAt: expect.any(String),
      });
    } finally {
      service.dispose();
    }
  });

  test("does not archive a missing workspace while its project root is unavailable, then recovers", async () => {
    const { projects, workspaces } = await registries();
    const projectRoot = path.join("/offline", "project");
    await projects.upsert(
      createPersistedProjectRecord({
        projectId: "project-y",
        rootPath: projectRoot,
        kind: "non_git",
        displayName: "Project Y",
        createdAt: timestamp,
        updatedAt: timestamp,
      }),
    );
    await workspaces.upsert(
      createPersistedWorkspaceRecord({
        workspaceId: "workspace-y",
        projectId: "project-y",
        cwd: path.join(projectRoot, "workspace"),
        kind: "directory",
        displayName: "Workspace Y",
        createdAt: timestamp,
        updatedAt: timestamp,
      }),
    );
    let reachable = false;
    const service = new WorkspaceReconciliationService({
      projectRegistry: projects,
      workspaceRegistry: workspaces,
      logger: pino({ level: "silent" }),
      inspectDirectory: async (target) => {
        if (target !== projectRoot) return "missing";
        if (reachable) return "directory";
        return "missing";
      },
    });
    try {
      expect((await service.runOnce()).changesApplied).toEqual([]);
      expect((await workspaces.get("workspace-y"))?.archivedAt).toBeNull();
      reachable = true;
      expect((await service.runOnce()).changesApplied).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "workspace_archived", workspaceId: "workspace-y" }),
        ]),
      );
    } finally {
      service.dispose();
    }
  });
});
