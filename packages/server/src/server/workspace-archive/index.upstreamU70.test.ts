import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { createGitHubService } from "../../services/github-service.js";
import { createTempDirSync, removeTempDirSync } from "../../test-utils/temp-dir.js";
import type { ActiveWorkspaceRef, ArchiveDependencies } from "../workspace-archive-service.js";
import type { ReadPaseoConfigResult } from "../../utils/paseo-config-file.js";
import { createWorkspaceArchive, orderWorkspacesDeepestPathFirst } from "./index.js";

function createDependencies(root: string, active: ActiveWorkspaceRef[]) {
  const archived: string[] = [];
  const deps: ArchiveDependencies = {
    paseoHome: root,
    lifecycle: null,
    github: createGitHubService(),
    workspaceGitService: {
      invalidateWorktrees: () => undefined,
      scheduleRefreshForCwd: () => undefined,
    },
    projectConfigStore: {
      read: async (): Promise<ReadPaseoConfigResult> => ({ ok: true, config: null }),
    },
    agentManager: {
      listAgents: () => [],
      getAgent: () => null,
      archiveAgent: async () => {
        throw new Error("unexpected archiveAgent call");
      },
      archiveSnapshot: async () => {
        throw new Error("unexpected archiveSnapshot call");
      },
    },
    agentStorage: { listByWorkspace: async () => [] },
    findWorkspaceIdForCwd: async () => null,
    listActiveWorkspaces: async () => active,
    archiveWorkspaceRecord: async (workspaceId) => {
      archived.push(workspaceId);
      const index = active.findIndex((candidate) => candidate.workspaceId === workspaceId);
      if (index >= 0) active.splice(index, 1);
    },
    emitWorkspaceUpdatesForWorkspaceIds: async () => undefined,
    markWorkspaceArchiving: () => undefined,
    clearWorkspaceArchiving: () => undefined,
    killTerminalsForWorkspace: async () => undefined,
    stopWorkspaceSetup: async () => undefined,
    assertWorkspaceAutomationAllowed: async () => undefined,
    isCheckoutUntrusted: async () => false,
  };
  return { deps, archived };
}

function workspace(workspaceId: string, cwd: string): ActiveWorkspaceRef {
  return {
    workspaceId,
    cwd,
    kind: "directory",
    worktreeRoot: null,
    isPaseoOwnedWorktree: false,
    mainRepoRoot: null,
  };
}

describe("workspace archive upstream behavior", () => {
  test("archives a directory workspace and clears its active record without deleting unowned content", async () => {
    const root = createTempDirSync("workspace-archive-u70-");
    try {
      const sentinel = `${root}/sentinel.txt`;
      writeFileSync(sentinel, "keep me\n", "utf8");
      const active = [workspace("workspace-1", root)];
      const { deps, archived } = createDependencies(root, active);
      const archive = createWorkspaceArchive(deps);

      await expect(
        archive.archive({
          scope: { kind: "workspace", workspaceId: "workspace-1" },
          force: true,
          skipBuiltInChecks: true,
          requestId: "archive-1",
        }),
      ).resolves.toMatchObject({
        status: "archived",
        archivedWorkspaceIds: ["workspace-1"],
        removedDirectory: false,
      });
      expect(archived).toEqual(["workspace-1"]);
      expect(active).toEqual([]);
      expect(readFileSync(sentinel, "utf8")).toBe("keep me\n");
    } finally {
      removeTempDirSync(root);
    }
  });

  test("reports missing workspaces without mutating active state and archives a mixed set independently", async () => {
    const root = createTempDirSync("workspace-archive-set-u70-");
    try {
      const active = [workspace("good", root)];
      const { deps, archived } = createDependencies(root, active);
      const archive = createWorkspaceArchive(deps);

      await expect(archive.inspect(["missing"])).resolves.toEqual([
        { workspaceId: "missing", warnings: [], error: "Workspace not found: missing" },
      ]);
      await expect(
        archive.archiveSet({
          workspaces: [
            { workspaceId: "good", cwd: root },
            { workspaceId: "missing", cwd: `${root}/missing` },
          ],
          force: true,
          requestId: "archive-set-1",
        }),
      ).resolves.toMatchObject({
        status: "archived",
        archivedWorkspaceIds: ["good"],
      });
      expect(archived).toEqual(["good"]);
    } finally {
      removeTempDirSync(root);
    }
  });

  test("orders nested workspaces deepest-first before teardown", () => {
    const ordered = orderWorkspacesDeepestPathFirst([
      { cwd: "/tmp/repo" },
      { cwd: "/tmp/repo/packages/app" },
      { cwd: "/tmp/repo/packages/app/src" },
    ]);
    expect(ordered.map(({ cwd }) => cwd)).toEqual([
      "/tmp/repo/packages/app/src",
      "/tmp/repo/packages/app",
      "/tmp/repo",
    ]);
  });
});
