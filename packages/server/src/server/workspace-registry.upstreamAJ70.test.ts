import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import pino from "pino";
import { describe, expect, test } from "vitest";

import { createTempDir } from "../test-utils/temp-dir.js";
import { writeJsonFileAtomic } from "./atomic-file.js";
import {
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
  FileBackedProjectRegistry,
  FileBackedWorkspaceRegistry,
} from "./workspace-registry.js";

const logger = pino({ level: "silent" });
const timestamp = "2026-12-29T00:00:00.000Z";

function workspace(workspaceId: string, projectId: string, extra?: { parentWorkspaceId?: string }) {
  return createPersistedWorkspaceRecord({
    workspaceId,
    projectId,
    parentWorkspaceId: extra?.parentWorkspaceId,
    cwd: `/tmp/${workspaceId}`,
    kind: "directory",
    displayName: workspaceId,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
}

describe("workspace registry upstream persistence behavior", () => {
  test("persists concurrent workspace additions as separate records in the real file", async () => {
    const home = await createTempDir("paseo-workspace-registry-concurrent-");
    const filePath = path.join(home, "projects", "workspaces.v2.json");
    const registry = new FileBackedWorkspaceRegistry(filePath, logger);
    await registry.initialize();

    const records = Array.from({ length: 12 }, (_, index) =>
      workspace(`workspace-${index}`, "project-concurrent"),
    );
    await Promise.all(records.map((record) => registry.upsert(record)));

    const stored = JSON.parse(await readFile(filePath, "utf8")) as unknown;
    expect(stored).toEqual(expect.arrayContaining(records));
    expect(stored).toHaveLength(records.length);

    const reopened = new FileBackedWorkspaceRegistry(filePath, logger);
    expect(await reopened.listAll()).toEqual(records);
  });

  test("retains project and parent ownership after reopening both registries", async () => {
    const home = await createTempDir("paseo-workspace-registry-ownership-");
    const projectsPath = path.join(home, "projects", "projects.json");
    const workspacesPath = path.join(home, "projects", "workspaces.v2.json");
    const projectRegistry = new FileBackedProjectRegistry(projectsPath, logger);
    const workspaceRegistry = new FileBackedWorkspaceRegistry(workspacesPath, logger);
    const project = createPersistedProjectRecord({
      projectId: "project-owner",
      rootPath: "/tmp/project-owner",
      kind: "non_git",
      displayName: "Project owner",
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const parent = workspace("workspace-parent", project.projectId);
    const child = workspace("workspace-child", project.projectId, {
      parentWorkspaceId: parent.workspaceId,
    });

    await projectRegistry.upsert(project);
    await workspaceRegistry.upsert(parent);
    await workspaceRegistry.upsert(child);

    const reopenedProjects = new FileBackedProjectRegistry(projectsPath, logger);
    const reopenedWorkspaces = new FileBackedWorkspaceRegistry(workspacesPath, logger);
    await Promise.all([reopenedProjects.initialize(), reopenedWorkspaces.initialize()]);

    expect(await reopenedProjects.get(project.projectId)).toEqual(project);
    expect(await reopenedWorkspaces.get(child.workspaceId)).toMatchObject({
      projectId: project.projectId,
      parentWorkspaceId: parent.workspaceId,
    });
    expect(await reopenedWorkspaces.listActive()).toEqual([parent, child]);
  });

  test("retries a failed write without publishing or losing the mutation", async () => {
    const home = await createTempDir("paseo-workspace-registry-retry-");
    const filePath = path.join(home, "workspaces.json");
    let failNextWrite = true;
    const registry = new FileBackedWorkspaceRegistry(filePath, logger, {
      writeRecords: async (target, records) => {
        if (failNextWrite) {
          failNextWrite = false;
          throw new Error("simulated disk failure");
        }
        await writeJsonFileAtomic(target, records);
      },
    });
    const mutations: string[] = [];
    registry.subscribeToMutations((mutation) => {
      mutations.push(`${mutation.kind}:${mutation.workspaceId}`);
    });
    const record = workspace("workspace-retry", "project-retry");

    await expect(registry.upsert(record)).rejects.toThrow("simulated disk failure");
    expect(await registry.get(record.workspaceId)).toBeNull();
    expect(mutations).toEqual([]);

    await registry.upsert(record);
    expect(await registry.get(record.workspaceId)).toEqual(record);
    expect(mutations).toEqual(["upsert:workspace-retry"]);

    const reopened = new FileBackedWorkspaceRegistry(filePath, logger);
    expect(await reopened.get(record.workspaceId)).toEqual(record);
  });

  test("recovers from an unreadable file on the next initialize attempt", async () => {
    const home = await createTempDir("paseo-workspace-registry-load-retry-");
    const filePath = path.join(home, "workspaces.json");
    await writeFile(filePath, "{not json");
    const registry = new FileBackedWorkspaceRegistry(filePath, logger);

    await expect(registry.initialize()).rejects.toMatchObject({
      problem: "unreadable",
    });

    const record = workspace("workspace-recovered", "project-recovered");
    await writeJsonFileAtomic(filePath, [record]);
    await registry.initialize();

    expect(await registry.get(record.workspaceId)).toEqual(record);
  });

  test("does not emit repeated archive mutations after the first archive wins", async () => {
    const home = await createTempDir("paseo-workspace-registry-duplicate-");
    const filePath = path.join(home, "workspaces.json");
    const registry = new FileBackedWorkspaceRegistry(filePath, logger);
    const record = workspace("workspace-duplicate", "project-duplicate");
    const mutations: string[] = [];
    registry.subscribeToMutations((mutation) => {
      mutations.push(`${mutation.kind}:${mutation.workspaceId}`);
    });

    await registry.upsert(record);
    const firstArchive = registry.archive(record.workspaceId, "2026-12-29T01:00:00.000Z", {
      autoArchivedChangeRequestUrl: "https://forge.example/change/1",
    });
    const secondArchive = registry.archive(record.workspaceId, "2026-12-29T02:00:00.000Z", {
      autoArchivedChangeRequestUrl: "https://forge.example/change/2",
    });

    await expect(firstArchive).resolves.toBe(true);
    await expect(secondArchive).resolves.toBe(false);
    expect(mutations).toEqual(["upsert:workspace-duplicate", "archive:workspace-duplicate"]);
    expect(await registry.get(record.workspaceId)).toMatchObject({
      archivedAt: "2026-12-29T01:00:00.000Z",
      autoArchivedChangeRequestUrl: "https://forge.example/change/1",
    });
  });
});
