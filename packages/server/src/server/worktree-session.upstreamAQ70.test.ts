import { join } from "node:path";

import pino from "pino";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { SessionOutboundMessage, WorkspaceSetupSnapshot } from "./messages.js";
import {
  createPaseoWorktreeWorkflow,
  handleCreatePaseoWorktreeRequest,
  handlePaseoWorktreeListRequest,
  handleWorkspaceSetupStatusRequest,
  runWorktreeSetupInBackground,
} from "./worktree-session.js";
import type {
  CreatePaseoWorktreeInput,
  CreatePaseoWorktreeResult,
} from "./paseo-worktree-service.js";
import {
  createPersistedWorkspaceRecord,
  type PersistedWorkspaceRecord,
} from "./workspace-registry.js";
import type { ProjectConfigStore } from "../utils/paseo-config-file.js";
import type { WorkspaceGitService } from "./workspace-git-service.js";
import { createTempDir } from "../test-utils/temp-dir.js";

const NOW = "2026-12-29T00:00:00.000Z";

function createWorkspace(overrides: Partial<PersistedWorkspaceRecord> = {}) {
  return createPersistedWorkspaceRecord({
    workspaceId: "workspace-aq70-session",
    projectId: "project-aq70-session",
    cwd: "/offline/worktree/packages/app",
    kind: "worktree",
    displayName: "AQ70 session workspace",
    title: "AQ70 session",
    branch: "feature/aq70",
    worktreeRoot: "/offline/worktree",
    isPaseoOwnedWorktree: true,
    mainRepoRoot: "/offline/repo",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  });
}

function createMemoryWorkspaceGitService(listedRoots: string[]): WorkspaceGitService {
  return {
    registerWorkspace: () => ({ unsubscribe: () => {} }),
    observeForge: () => ({ unsubscribe: () => {} }),
    onSnapshotUpdated: () => ({ unsubscribe: () => {} }),
    onSnapshotInvalidated: () => ({ unsubscribe: () => {} }),
    getCheckout: async (cwd) => ({
      cwd,
      isGit: false,
      currentBranch: null,
      remoteUrl: null,
      worktreeRoot: null,
      isPaseoOwnedWorktree: false,
      mainRepoRoot: null,
    }),
    getGitSnapshot: async () => {
      throw new Error("getGitSnapshot is not used by worktree-session tests");
    },
    getSnapshot: async () => {
      throw new Error("getSnapshot is not used by worktree-session tests");
    },
    resolveForge: async () => {
      throw new Error("resolveForge is not used by worktree-session tests");
    },
    getCheckoutDiff: async () => {
      throw new Error("getCheckoutDiff is not used by worktree-session tests");
    },
    validateBranchRef: async () => {
      throw new Error("validateBranchRef is not used by worktree-session tests");
    },
    hasLocalBranch: async () => {
      throw new Error("hasLocalBranch is not used by worktree-session tests");
    },
    suggestBranchesForCwd: async () => {
      throw new Error("suggestBranchesForCwd is not used by worktree-session tests");
    },
    listStashes: async () => {
      throw new Error("listStashes is not used by worktree-session tests");
    },
    listWorktrees: async (cwdOrRepoRoot) => {
      listedRoots.push(cwdOrRepoRoot);
      return [
        {
          path: "/offline/repo/.paseo/worktrees/aq70",
          createdAt: NOW,
          branchName: "feature/aq70",
          head: "abc123",
        },
      ];
    },
    invalidateWorktrees: () => {},
    getProjectSlug: async () => {
      throw new Error("getProjectSlug is not used by worktree-session tests");
    },
    resolveRepoRoot: async () => {
      throw new Error("resolveRepoRoot is not used by worktree-session tests");
    },
    resolveRepoRemoteUrl: async () => {
      throw new Error("resolveRepoRemoteUrl is not used by worktree-session tests");
    },
    refresh: async () => {},
    requestWorkingTreeWatch: async () => {
      throw new Error("requestWorkingTreeWatch is not used by worktree-session tests");
    },
    scheduleRefreshForCwd: () => {},
    onWorkspaceStateMayHaveChanged: () => {},
    markUnwatchedStateStale: () => {},
    invalidateForge: () => {},
    getMetrics: () => {
      throw new Error("getMetrics is not used by worktree-session tests");
    },
    dispose: async () => {},
  };
}

function createResult(workspace: PersistedWorkspaceRecord): CreatePaseoWorktreeResult {
  return {
    worktree: {
      worktreePath: "/offline/worktree",
      branchName: "feature/aq70",
    },
    intent: {
      kind: "branch-off",
      branchName: "feature/aq70",
      baseBranch: "refs/heads/main",
    },
    workspace,
    repoRoot: "/offline/repo",
    created: false,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("worktree session upstream AQ70", () => {
  test("recovers a persisted blocked setup status from cwd when no worktree root was stored", async () => {
    const emitted: SessionOutboundMessage[] = [];
    const workspace = createWorkspace({
      cwd: "/offline/legacy-worktree",
      worktreeRoot: null,
      branch: "legacy-branch",
      untrustedSource: {
        kind: "change_request",
        forge: "github",
        number: 70,
        headRepository: "contributor/paseo",
      },
    });

    await handleWorkspaceSetupStatusRequest(
      {
        emit: (message) => emitted.push(message),
        workspaceSetupSnapshots: new Map<string, WorkspaceSetupSnapshot>(),
        getWorkspace: async (workspaceId) =>
          workspaceId === workspace.workspaceId ? workspace : null,
      },
      {
        type: "workspace_setup_status_request",
        workspaceId: workspace.workspaceId,
        requestId: "status-aq70",
      },
    );

    expect(emitted).toEqual([
      {
        type: "workspace_setup_status_response",
        payload: {
          requestId: "status-aq70",
          workspaceId: workspace.workspaceId,
          snapshot: {
            status: "blocked",
            error: null,
            blockedSource: workspace.untrustedSource,
            detail: {
              type: "worktree_setup",
              worktreePath: workspace.cwd,
              branchName: "legacy-branch",
              log: "",
              commands: [],
            },
          },
        },
      },
    ]);
  });

  test("selects repoRoot over cwd for worktree listing", async () => {
    const emitted: SessionOutboundMessage[] = [];
    const listedRoots: string[] = [];
    const workspaceGitService = createMemoryWorkspaceGitService(listedRoots);

    await handlePaseoWorktreeListRequest(
      {
        emit: (message) => emitted.push(message),
        workspaceGitService,
      },
      {
        type: "paseo_worktree_list_request",
        cwd: "/offline/request-cwd",
        repoRoot: "/offline/repo",
        requestId: "list-aq70",
      },
    );

    expect(listedRoots).toEqual(["/offline/repo"]);
    expect(emitted).toEqual([
      {
        type: "paseo_worktree_list_response",
        payload: {
          requestId: "list-aq70",
          error: null,
          worktrees: [
            {
              worktreePath: "/offline/repo/.paseo/worktrees/aq70",
              createdAt: NOW,
              branchName: "feature/aq70",
              head: "abc123",
            },
          ],
        },
      },
    ]);
  });

  test("forwards explicit path roots and schedules one setup lifecycle after creation", async () => {
    vi.useFakeTimers();
    const workspace = createWorkspace();
    const result = createResult(workspace);
    const receivedInputs: CreatePaseoWorktreeInput[] = [];
    const setupOperations: Array<(signal: AbortSignal) => Promise<void>> = [];
    const warmed: string[] = [];
    const named: string[] = [];
    const emitted: SessionOutboundMessage[] = [];

    const workflow = createPaseoWorktreeWorkflow(
      {
        paseoHome: "/offline/dependency-home",
        createPaseoWorktree: async (input) => {
          receivedInputs.push(input);
          return result;
        },
        warmWorkspaceGitData: async (record) => {
          warmed.push(record.workspaceId);
        },
        autoNameWorkspaceBranchForFirstAgent: ({ workspace: record }) => {
          named.push(record.workspaceId);
        },
        emitWorkspaceUpdateForWorkspaceId: async () => {},
        cacheWorkspaceSetupSnapshot: () => {},
        emit: (message) => emitted.push(message),
        sessionLogger: pino({ level: "silent" }),
        terminalManager: null,
        scriptRuntimeStore: null,
        projectConfigStore: {
          read: async () => ({ ok: true, config: null }),
        } satisfies Pick<ProjectConfigStore, "read">,
        getDaemonTcpPort: null,
        getDaemonTcpHost: null,
        onScriptsChanged: null,
        lifecycle: null,
        startWorkspaceSetup: (_workspaceId, operation) => {
          setupOperations.push(operation);
        },
      },
      {
        cwd: "/offline/request-cwd",
        worktreeSlug: "aq70",
        paseoHome: "/offline/input-home",
        worktreesRoot: "/offline/input-worktrees",
        firstAgentContext: { attachments: [], prompt: "name this workspace" },
      },
    );

    await expect(workflow).resolves.toBe(result);
    await vi.runAllTimersAsync();

    expect(receivedInputs).toEqual([
      expect.objectContaining({
        cwd: "/offline/request-cwd",
        worktreeSlug: "aq70",
        paseoHome: "/offline/input-home",
        worktreesRoot: "/offline/input-worktrees",
      }),
    ]);
    expect(named).toEqual([workspace.workspaceId]);
    expect(warmed).toEqual([workspace.workspaceId]);
    expect(setupOperations).toHaveLength(1);
    expect(emitted).toEqual([]);
  });

  test("emits failed setup progress and performs the final workspace update when config loading fails", async () => {
    const tempDir = await createTempDir("paseo-worktree-session-upstreamAQ70-");
    const workspacePath = join(tempDir, "workspace");
    const snapshots = new Map<string, WorkspaceSetupSnapshot>();
    const emitted: SessionOutboundMessage[] = [];
    let workspaceUpdates = 0;

    await runWorktreeSetupInBackground(
      {
        paseoHome: join(tempDir, "paseo-home"),
        emitWorkspaceUpdateForWorkspaceId: async () => {
          workspaceUpdates += 1;
        },
        scriptRuntimeStore: null,
        getDaemonTcpPort: null,
        getDaemonTcpHost: null,
        onScriptsChanged: null,
        lifecycle: null,
        cacheWorkspaceSetupSnapshot: (workspaceId, snapshot) => {
          snapshots.set(workspaceId, snapshot);
        },
        emit: (message) => emitted.push(message),
        sessionLogger: pino({ level: "silent" }),
        terminalManager: null,
        projectConfigStore: {
          read: async () => ({
            ok: false,
            configPath: join(workspacePath, "paseo.json"),
            error: new Error("offline config failure"),
          }),
        } satisfies Pick<ProjectConfigStore, "read">,
      },
      {
        requestCwd: workspacePath,
        repoRoot: tempDir,
        workspaceId: "workspace-aq70-failed-setup",
        worktree: { worktreePath: workspacePath, branchName: "feature/aq70" },
        shouldBootstrap: true,
        slug: "feature-aq70",
        worktreePath: workspacePath,
        workspaceCwd: workspacePath,
      },
    );

    const progress = emitted.filter(
      (message): message is Extract<SessionOutboundMessage, { type: "workspace_setup_progress" }> =>
        message.type === "workspace_setup_progress",
    );
    expect(progress.map((message) => message.payload.status)).toEqual(["running", "failed"]);
    expect(progress[1]?.payload.error).toContain("offline config failure");
    expect(snapshots.get("workspace-aq70-failed-setup")).toMatchObject({
      status: "failed",
      error: expect.stringContaining("offline config failure"),
    });
    expect(workspaceUpdates).toBe(1);
  });

  test("converts creation failure into one request response without publishing a workspace", async () => {
    const emitted: SessionOutboundMessage[] = [];
    const sessionLogger = pino({ level: "silent" });

    await handleCreatePaseoWorktreeRequest(
      {
        paseoHome: "/offline/home",
        sessionLogger,
        emit: (message) => emitted.push(message),
        createPaseoWorktreeWorkflow: async () => {
          throw new Error("offline creation failure");
        },
        describeWorkspaceRecord: async () => {
          throw new Error("descriptor must not be requested");
        },
      },
      {
        type: "create_paseo_worktree_request",
        cwd: "/offline/request-cwd",
        worktreeSlug: "aq70",
        requestId: "create-aq70",
      },
    );

    expect(emitted).toEqual([
      {
        type: "create_paseo_worktree_response",
        payload: {
          requestId: "create-aq70",
          workspace: null,
          setupTerminalId: null,
          error: "offline creation failure",
          errorCode: "unknown",
        },
      },
    ]);
  });
});
