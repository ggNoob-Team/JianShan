import { describe, expect, test } from "vitest";

import { createGitHubService } from "../../services/github-service.js";
import { createPersistedWorkspaceRecord } from "../workspace-registry.js";

import {
  archiveCommand,
  createPaseoWorktreeCommand,
  listPaseoWorktreesCommand,
  type ArchiveCommandDependencies,
  type CreatePaseoWorktreeCommandDependencies,
} from "./commands.js";

const result = {
  worktree: { worktreePath: "/memory/worktrees/feature", branchName: "feature" },
  intent: { kind: "branch-off" as const, baseBranch: "main", branchName: "feature" },
  workspace: createPersistedWorkspaceRecord({
    workspaceId: "workspace-242",
    projectId: "project-242",
    cwd: "/memory/worktrees/feature",
    kind: "worktree",
    displayName: "feature",
    createdAt: "2026-12-30T00:00:00.000Z",
    updatedAt: "2026-12-30T00:00:00.000Z",
    archivedAt: null,
  }),
  repoRoot: "/memory/repo",
  created: true,
};

describe("worktree commands upstream AU Wave242", () => {
  test("forwards list worktree reasons only when supplied", async () => {
    const calls: Array<{ cwd: string; options?: { reason?: string } }> = [];
    const deps = {
      workspaceGitService: {
        listWorktrees: async (cwd: string, options?: { reason?: string }) => {
          calls.push({ cwd, options });
          return [];
        },
      },
    };

    await listPaseoWorktreesCommand(deps, { cwd: "/memory/repo" });
    await listPaseoWorktreesCommand(deps, { cwd: "/memory/repo", reason: "refresh" });
    expect(calls).toEqual([
      { cwd: "/memory/repo", options: undefined },
      { cwd: "/memory/repo", options: { reason: "refresh" } },
    ]);
  });

  test("merges command-level placement defaults into the worktree workflow", async () => {
    const calls: unknown[] = [];
    const deps: CreatePaseoWorktreeCommandDependencies<typeof result> = {
      paseoHome: "/memory/default-home",
      worktreesRoot: "/memory/default-worktrees",
      createPaseoWorktreeWorkflow: async (input) => {
        calls.push(input);
        return result;
      },
    };

    await expect(
      createPaseoWorktreeCommand(deps, { cwd: "/memory/repo", worktreeSlug: "feature" }),
    ).resolves.toEqual({ ok: true, createdWorktree: result });
    expect(calls).toEqual([
      {
        cwd: "/memory/repo",
        worktreeSlug: "feature",
        paseoHome: "/memory/default-home",
        worktreesRoot: "/memory/default-worktrees",
      },
    ]);
  });

  test("returns a wire error when worktree creation is unavailable or fails", async () => {
    await expect(createPaseoWorktreeCommand({}, { cwd: "/memory/repo" })).resolves.toMatchObject({
      ok: false,
      error: { message: "Paseo worktree service is not configured" },
    });

    await expect(
      createPaseoWorktreeCommand(
        {
          createPaseoWorktreeWorkflow: async () => {
            throw new Error("workflow failed");
          },
        },
        { cwd: "/memory/repo" },
      ),
    ).resolves.toMatchObject({ ok: false, error: { message: "workflow failed" } });
  });

  test("rejects archive requests with missing target information before archive side effects", async () => {
    const dependencies = {
      workspaceGitService: {
        listWorktrees: async () => [],
        invalidateWorktrees: () => {},
        scheduleRefreshForCwd: () => {},
      },
      github: createGitHubService({ resolveGhPath: async () => null }),
      projectConfigStore: { read: async () => ({ ok: true as const, config: null }) },
      agentManager: {
        listAgents: () => [],
        getAgent: () => null,
        archiveAgent: () => {
          throw new Error("archiveAgent must not run");
        },
        archiveSnapshot: () => {
          throw new Error("archiveSnapshot must not run");
        },
      },
      agentStorage: { listByWorkspace: async () => [] },
      findWorkspaceIdForCwd: async () => null,
      listActiveWorkspaces: async () => [],
      archiveWorkspaceRecord: async () => {},
      emitWorkspaceUpdatesForWorkspaceIds: async () => {},
      markWorkspaceArchiving: () => {},
      clearWorkspaceArchiving: () => {},
      killTerminalsForWorkspace: async () => {},
      assertWorkspaceAutomationAllowed: async () => {},
      isCheckoutUntrusted: async () => false,
      lifecycle: null,
    } satisfies ArchiveCommandDependencies;
    await expect(archiveCommand(dependencies, { requestId: "archive-1" })).rejects.toThrow(
      "worktreePath, worktreeSlug, or repoRoot+branchName is required",
    );
  });
});
