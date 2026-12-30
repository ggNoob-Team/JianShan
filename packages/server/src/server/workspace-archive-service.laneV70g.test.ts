import { describe, expect, test, vi } from "vitest";
import {
  createPersistedWorkspaceRecord,
  type PersistedWorkspaceRecord,
} from "./workspace-registry.js";
import {
  archivePersistedWorkspaceRecord,
  requireActiveWorkspaceForArchive,
  resolveWorkspaceIdAtPath,
} from "./workspace-archive-service.js";

function workspace(overrides: Partial<PersistedWorkspaceRecord> = {}): PersistedWorkspaceRecord {
  return createPersistedWorkspaceRecord({
    workspaceId: "workspace-lane-v70g",
    projectId: "project-lane-v70g",
    cwd: "/tmp/lane-v70g",
    kind: "directory",
    displayName: "lane-v70g",
    title: "Lane V70g",
    branch: null,
    worktreeRoot: null,
    baseBranch: null,
    isPaseoOwnedWorktree: false,
    mainRepoRoot: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    archivedAt: null,
    autoArchivedChangeRequestUrl: null,
    pinnedAt: null,
    background: false,
    ...overrides,
  });
}

describe("workspace archive lane V70g", () => {
  test("requires an active workspace and reports the missing id explicitly", async () => {
    const active = workspace();
    const dependencies = {
      listActiveWorkspaces: async () => [
        {
          workspaceId: active.workspaceId,
          cwd: active.cwd,
          kind: active.kind,
          worktreeRoot: active.worktreeRoot,
          isPaseoOwnedWorktree: active.isPaseoOwnedWorktree,
          mainRepoRoot: active.mainRepoRoot,
        },
      ],
    };

    await expect(
      requireActiveWorkspaceForArchive(dependencies, active.workspaceId),
    ).resolves.toEqual(
      expect.objectContaining({ workspaceId: active.workspaceId, cwd: active.cwd }),
    );
    await expect(
      requireActiveWorkspaceForArchive(dependencies, "missing-workspace"),
    ).rejects.toThrow("Workspace not found: missing-workspace");
  });

  test("archives an active persisted record once and treats missing or already archived records as no-ops", async () => {
    const active = workspace();
    const archived = workspace({
      workspaceId: "archived-workspace-lane-v70g",
      archivedAt: "2026-12-02T00:00:00.000Z",
    });
    const records = new Map([
      [active.workspaceId, active],
      [archived.workspaceId, archived],
    ]);
    const archive = vi.fn(async (workspaceId: string, archivedAt: string) => {
      const current = records.get(workspaceId);
      if (!current) return false;
      records.set(workspaceId, { ...current, archivedAt });
      return true;
    });
    const registry = {
      get: async (workspaceId: string) => records.get(workspaceId) ?? null,
      archive,
    };

    await expect(
      archivePersistedWorkspaceRecord({
        workspaceId: active.workspaceId,
        workspaceRegistry: registry,
        archivedAt: "2026-12-03T00:00:00.000Z",
        context: { autoArchivedChangeRequestUrl: "https://example.test/change/70" },
      }),
    ).resolves.toEqual(active);
    expect(archive).toHaveBeenCalledWith(active.workspaceId, "2026-12-03T00:00:00.000Z", {
      autoArchivedChangeRequestUrl: "https://example.test/change/70",
    });

    await expect(
      archivePersistedWorkspaceRecord({
        workspaceId: archived.workspaceId,
        workspaceRegistry: registry,
        archivedAt: "2026-12-04T00:00:00.000Z",
      }),
    ).resolves.toEqual(archived);
    await expect(
      archivePersistedWorkspaceRecord({
        workspaceId: "missing-workspace",
        workspaceRegistry: registry,
      }),
    ).resolves.toBeNull();
    expect(archive).toHaveBeenCalledTimes(1);
  });

  test("prefers a worktree record when resolving a path with multiple active records", async () => {
    const targetPath = "/tmp/lane-v70g-worktree";
    const directoryId = "directory-record";
    const worktreeId = "worktree-record";
    const result = await resolveWorkspaceIdAtPath(
      {
        listActiveWorkspaces: async () => [
          {
            workspaceId: directoryId,
            cwd: targetPath,
            kind: "directory",
            worktreeRoot: null,
            isPaseoOwnedWorktree: false,
            mainRepoRoot: null,
          },
          {
            workspaceId: worktreeId,
            cwd: targetPath,
            kind: "worktree",
            worktreeRoot: targetPath,
            isPaseoOwnedWorktree: true,
            mainRepoRoot: "/tmp/main-repo",
          },
        ],
        findWorkspaceIdForCwd: async () => directoryId,
      },
      targetPath,
    );

    expect(result).toBe(worktreeId);
  });
});
