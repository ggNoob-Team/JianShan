import { describe, expect, test } from "vitest";
import type { WorkspaceDescriptorPayload } from "./messages.js";
import { WorkspaceDirectory } from "./workspace-directory.js";
import type { PersistedProjectRecord, PersistedWorkspaceRecord } from "./workspace-registry.js";
import { createTestLogger } from "../test-utils/test-logger.js";

const NOW = "2026-12-29T00:00:00.000Z";

function project(id: string, archivedAt: string | null = null): PersistedProjectRecord {
  return {
    projectId: id,
    rootPath: `/repo/${id}`,
    kind: "git",
    displayName: id,
    projectKey: null,
    customName: null,
    customIconRevision: null,
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt,
  };
}

function createWorkspaceRecord(
  id: string,
  projectId: string,
  overrides: Partial<PersistedWorkspaceRecord> = {},
): PersistedWorkspaceRecord {
  return {
    workspaceId: id,
    projectId,
    cwd: `/repo/${projectId}/${id}`,
    kind: "directory",
    displayName: id,
    title: id,
    branch: null,
    worktreeRoot: null,
    baseBranch: null,
    isPaseoOwnedWorktree: false,
    isPaseoOwnedDirectory: false,
    mainRepoRoot: null,
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
    autoArchivedChangeRequestUrl: null,
    pinnedAt: null,
    metadata: {},
    background: false,
    ...overrides,
  };
}

function descriptor(record: PersistedWorkspaceRecord): WorkspaceDescriptorPayload {
  return {
    id: record.workspaceId,
    projectId: record.projectId,
    projectDisplayName: record.projectId,
    projectCustomName: null,
    projectCustomIconRevision: null,
    projectRootPath: record.projectId ? `/repo/${record.projectId}` : null,
    workspaceDirectory: record.cwd,
    projectKind: "git",
    workspaceKind: record.kind,
    background: record.background,
    name: record.displayName,
    title: record.title,
    branch: record.branch,
    pinnedAt: record.pinnedAt,
    archivingAt: null,
    status: "done",
    statusEnteredAt: null,
    activityAt: null,
    lastUserMessageAt: null,
    diffStat: null,
    scripts: [],
    gitRuntime: null,
    githubRuntime: null,
  };
}

function createDirectory(records: PersistedWorkspaceRecord[], projects: PersistedProjectRecord[]) {
  const deferred = new Set<string>();
  return new WorkspaceDirectory({
    logger: createTestLogger(),
    projectRegistry: {
      list: async () => projects,
      get: async (id) => projects.find((entry) => entry.projectId === id) ?? null,
    },
    workspaceRegistry: {
      listActive: async () => records.filter((record) => !record.archivedAt),
      get: async (id) => records.find((record) => record.workspaceId === id) ?? null,
      isPublicationDeferred: (id) => deferred.has(id),
    },
    getArchivingAt: () => null,
    listAgentPayloads: async () => [],
    workspaceLastUserMessageTimes: async () => new Map(),
    listProviderSubagentActivity: async () => [],
    listTerminalActivityContributions: async () => [],
    isProviderVisibleToClient: () => true,
    resolveWorkspaceName: (record) => record.displayName,
    buildWorkspaceDescriptor: async ({ workspace: record }) => descriptor(record),
  });
}

describe("workspace directory upstream V70", () => {
  test("paginates sorted descriptors without moving the cursor or duplicating records", async () => {
    const records = [
      createWorkspaceRecord("beta", "project-a"),
      createWorkspaceRecord("alpha", "project-a"),
    ];
    const directory = createDirectory(records, [project("project-a")]);
    const first = await directory.listFetchEntries({
      type: "fetch_workspaces_request",
      requestId: "page-1",
      sort: [{ key: "name", direction: "asc" }],
      page: { limit: 1 },
    });
    const second = await directory.listFetchEntries({
      type: "fetch_workspaces_request",
      requestId: "page-2",
      sort: [{ key: "name", direction: "asc" }],
      page: { limit: 1, cursor: first.pageInfo.nextCursor ?? undefined },
    });

    expect(first.entries.map((entry) => entry.id)).toEqual(["alpha"]);
    expect(first.pageInfo.hasMore).toBe(true);
    expect(second.entries.map((entry) => entry.id)).toEqual(["beta"]);
    expect(second.pageInfo.hasMore).toBe(false);
    expect(second.pageInfo.prevCursor).toBe(first.pageInfo.nextCursor);
  });

  test("filters background workspaces from normal queries and exposes them when requested", async () => {
    const records = [
      createWorkspaceRecord("visible", "project-a"),
      createWorkspaceRecord("background", "project-a", { background: true }),
    ];
    const directory = createDirectory(records, [project("project-a")]);

    await expect(directory.queryWorkspaces({ limit: 10 })).resolves.toMatchObject({
      workspaces: [expect.objectContaining({ id: "visible" })],
      totalCount: 1,
      hasMore: false,
    });
    const all = await directory.queryWorkspaces({ includeBackground: true, limit: 10 });
    expect(all.workspaces.map((entry) => entry.id).sort()).toEqual(["background", "visible"]);
    expect(all.totalCount).toBe(2);
    expect(all.hasMore).toBe(false);
  });

  test("treats a deferred workspace as an empty project until publication resumes", async () => {
    const record = createWorkspaceRecord("deferred", "project-a");
    const deferredDirectory = new WorkspaceDirectory({
      logger: createTestLogger(),
      projectRegistry: {
        list: async () => [project("project-a")],
        get: async () => project("project-a"),
      },
      workspaceRegistry: {
        listActive: async () => [record],
        get: async () => record,
        isPublicationDeferred: () => true,
      },
      getArchivingAt: () => null,
      listAgentPayloads: async () => [],
      workspaceLastUserMessageTimes: async () => new Map(),
      listProviderSubagentActivity: async () => [],
      listTerminalActivityContributions: async () => [],
      isProviderVisibleToClient: () => true,
      resolveWorkspaceName: (entry) => entry.displayName,
      buildWorkspaceDescriptor: async ({ workspace: entry }) => descriptor(entry),
    });

    await expect(deferredDirectory.listEmptyProjects()).resolves.toEqual([
      expect.objectContaining({ projectId: "project-a", projectDisplayName: "project-a" }),
    ]);
    await expect(deferredDirectory.listObservationTargets()).resolves.toEqual([]);
  });

  test("returns an empty observation status map without touching aggregation dependencies", async () => {
    const directory = createDirectory(
      [createWorkspaceRecord("alpha", "project-a")],
      [project("project-a")],
    );
    await expect(directory.listObservationStatusByWorkspaceId(new Set())).resolves.toEqual(
      new Map(),
    );
  });
});
