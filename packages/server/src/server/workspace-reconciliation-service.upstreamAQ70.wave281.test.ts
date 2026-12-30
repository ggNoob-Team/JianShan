import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";
import { createStub } from "./test-utils/class-mocks.js";
import {
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
  type ProjectRegistry,
  type WorkspaceRegistry,
} from "./workspace-registry.js";
import {
  WorkspaceReconciliationService,
  type ProjectRootWatch,
} from "./workspace-reconciliation-service.js";

const time = "2026-12-30T00:00:00.000Z";
function project(id: string, rootPath: string) {
  return createPersistedProjectRecord({
    projectId: id,
    rootPath,
    kind: "non_git",
    displayName: id,
    createdAt: time,
    updatedAt: time,
  });
}
function workspace(id: string, projectId: string | null, cwd: string, owned = false) {
  return createPersistedWorkspaceRecord({
    workspaceId: id,
    projectId,
    cwd,
    kind: "directory",
    displayName: id,
    isPaseoOwnedDirectory: owned,
    createdAt: time,
    updatedAt: time,
  });
}
function registries(
  projects: ReturnType<typeof project>[],
  workspaces: ReturnType<typeof workspace>[],
  archived: string[],
) {
  const projectMap = new Map(projects.map((p) => [p.projectId, p]));
  const workspaceMap = new Map(workspaces.map((w) => [w.workspaceId, w]));
  const projectRegistry = createStub<ProjectRegistry>({
    list: async () => [...projectMap.values()],
    get: async (id: string) => projectMap.get(id) ?? null,
    subscribeToMutations: () => () => {},
  });
  const workspaceRegistry = createStub<WorkspaceRegistry>({
    listActive: async () => [...workspaceMap.values()].filter((w) => !w.archivedAt),
    listAll: async () => [...workspaceMap.values()],
    get: async (id: string) => workspaceMap.get(id) ?? null,
    archive: async (id: string, at: string) => {
      const w = workspaceMap.get(id);
      if (!w || w.archivedAt) return false;
      workspaceMap.set(id, { ...w, archivedAt: at });
      archived.push(id);
      return true;
    },
    subscribeToMutations: () => () => {},
  });
  return { projectRegistry, workspaceRegistry };
}
const watches: Array<{ close: () => void }> = [];
const watchProjectRoot: ProjectRootWatch = (_root, _options, _onChange, _onError) => {
  const watcher = {
    close: () => {
      watcherClosed = true;
    },
  };
  watches.push(watcher);
  return watcher;
};
let watcherClosed = false;

afterEach(() => {
  watches.splice(0);
  watcherClosed = false;
});

describe("workspace reconciliation upstream AQ70 Wave281", () => {
  test("archives a missing owned workspace only when its project root remains reachable", async () => {
    const archived: string[] = [];
    const p = project("p", "/offline/project");
    const w = workspace("w", "p", "/offline/project/missing");
    const { projectRegistry, workspaceRegistry } = registries([p], [w], archived);
    const service = new WorkspaceReconciliationService({
      projectRegistry,
      workspaceRegistry,
      logger: pino({ level: "silent" }),
      inspectDirectory: async (path) => (path === p.rootPath ? "directory" : "missing"),
    });
    const result = await service.runOnce();
    expect(archived).toEqual(["w"]);
    expect(result.changesApplied).toEqual([
      expect.objectContaining({
        kind: "workspace_archived",
        workspaceId: "w",
        reason: "directory_missing",
      }),
    ]);
    service.dispose();
  });

  test("protects records when the project root is unavailable and disposes all watches", async () => {
    const archived: string[] = [];
    const p = project("p", "/offline/unmounted");
    const w = workspace("w", "p", "/offline/unmounted/missing");
    const { projectRegistry, workspaceRegistry } = registries([p], [w], archived);
    const service = new WorkspaceReconciliationService({
      projectRegistry,
      workspaceRegistry,
      logger: pino({ level: "silent" }),
      inspectDirectory: async () => "missing",
      watchProjectRoot,
    });
    await service.start();
    expect(watches).toHaveLength(1);
    const result = await service.runOnce();
    expect(result.changesApplied).toEqual([]);
    service.dispose();
    expect(watcherClosed).toBe(true);
  });

  test("archives projectless owned workspaces after the managed home anchor becomes reachable", async () => {
    const archived: string[] = [];
    const w = workspace("owned", null, "/offline/home/workspaces/owned", true);
    const { projectRegistry, workspaceRegistry } = registries([], [w], archived);
    const service = new WorkspaceReconciliationService({
      paseoHome: "/offline/home",
      projectRegistry,
      workspaceRegistry,
      logger: pino({ level: "silent" }),
      inspectDirectory: async (path) => (path === "/offline/home" ? "directory" : "missing"),
    });
    const result = await service.runOnce();
    expect(archived).toEqual(["owned"]);
    expect(result.changesApplied).toEqual([
      expect.objectContaining({ workspaceId: "owned", reason: "directory_missing" }),
    ]);
    service.dispose();
  });
});
