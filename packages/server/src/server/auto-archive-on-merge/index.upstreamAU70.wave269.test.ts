import { resolve } from "node:path";
import pino from "pino";
import { describe, expect, test, vi } from "vitest";

import { setupAutoArchiveOnMerge, type AutoArchiveOnMergeOptions } from "./index.js";
import type { AgentManager } from "../agent/agent-manager.js";
import type { AgentStorage } from "../agent/agent-storage.js";
import type { DaemonConfigStore } from "../daemon-config-store.js";
import type { ProjectConfigStore } from "../../utils/paseo-config-file.js";
import type { TerminalManager } from "../../terminal/terminal-manager.js";
import type { ForgeService } from "../../services/forge-service.js";
import type { WorkspaceGitServiceImpl } from "../workspace-git-service.js";
import { createStub } from "../test-utils/class-mocks.js";
import type {
  WorkspaceGitRuntimeSnapshot,
  WorkspaceGitSnapshotUpdatedListener,
} from "../workspace-git-service.js";
import type { ActiveWorkspaceRef } from "../workspace-archive-service.js";

function snapshot(cwd: string, state: "open" | "merged"): WorkspaceGitRuntimeSnapshot {
  return {
    cwd,
    git: {
      isGit: true,
      repoRoot: "/memory/repo",
      mainRepoRoot: "/memory/repo",
      worktreeRelativeCwd: null,
      currentBranch: "feature",
      headSha: "sha-269",
      remoteUrl: "https://github.com/acme/repo.git",
      isPaseoOwnedWorktree: true,
      isDirty: false,
      baseRef: "main",
      baseRefExact: null,
      comparisonBaseRef: null,
      defaultBaseRef: "main",
      baseRefBranch: null,
      aheadBehind: { ahead: 0, behind: 0 },
      upstreamRef: null,
      aheadOfOrigin: 0,
      behindOfOrigin: 0,
      upstreamState: "none",
      hasRemote: true,
      pullRemote: "origin",
      pushRemote: "origin",
      firstPushRemote: "origin",
      diffStat: null,
    },
    forge: {
      featuresEnabled: true,
      authState: "authenticated",
      pullRequest: {
        url: "https://github.com/acme/repo/pull/269",
        title: "Merged change",
        state,
        baseRefName: "main",
        headRefName: "feature",
        headSha: "sha-269",
        isMerged: state === "merged",
      },
      error: null,
    },
  };
}

function createOptions(
  getSnapshot: (cwd: string) => Promise<WorkspaceGitRuntimeSnapshot>,
): AutoArchiveOnMergeOptions {
  return {
    logger: pino({ level: "silent" }),
    daemonConfigStore: createStub<DaemonConfigStore>({
      get: () => ({ autoArchiveAfterMerge: true }),
    }),
    workspaceGitService: createStub<WorkspaceGitServiceImpl>({
      onSnapshotUpdated: () => ({ unsubscribe: () => {} }),
      getSnapshot,
    }),
    listActiveWorkspaces: async () => [],
    paseoHome: "/memory/paseo",
    projectConfigStore: createStub<ProjectConfigStore>({}),
    github: createStub<ForgeService>({}),
    agentManager: createStub<AgentManager>({}),
    agentStorage: createStub<AgentStorage>({}),
    terminalManager: createStub<TerminalManager>({}),
    findWorkspaceIdForCwd: async () => null,
    getAutoArchivedChangeRequestUrl: async () => null,
    archiveWorkspaceRecord: async () => {},
    markWorkspaceArchiving: () => {},
    clearWorkspaceArchiving: () => {},
    emitWorkspaceUpdatesForWorkspaceIds: async () => {},
    assertWorkspaceAutomationAllowed: async () => {},
    isCheckoutUntrusted: async () => false,
    lifecycle: null,
  };
}

async function flushPromises(): Promise<void> {
  for (let index = 0; index < 5; index += 1) await Promise.resolve();
}

function activeWorkspace(workspaceId: string, workspaceCwd: string): ActiveWorkspaceRef {
  return {
    workspaceId,
    cwd: workspaceCwd,
    kind: "worktree",
    worktreeRoot: "/memory/repo/worktree",
    isPaseoOwnedWorktree: true,
    mainRepoRoot: "/memory/repo",
  };
}

describe("auto archive on merge index upstream AU Wave269", () => {
  test("deduplicates merge events for equivalent cwd paths while archive is in flight", async () => {
    const listeners: WorkspaceGitSnapshotUpdatedListener[] = [];
    const archived: string[] = [];
    const options = optionsFor(async () => snapshot("/memory/repo/worktree", "merged"));
    options.workspaceGitService.onSnapshotUpdated = (next) => {
      listeners.push(next);
      return { unsubscribe: () => {} };
    };
    options.listActiveWorkspaces = async () => [
      activeWorkspace("workspace-269", "/memory/repo/worktree"),
    ];
    const deps = {
      archiveIfSafe: async (input: { workspaceId: string }) => {
        archived.push(input.workspaceId);
        await Promise.resolve();
      },
      resolvePath: resolve,
    };
    setupAutoArchiveOnMerge(options, deps);
    const listener = listeners[0];
    if (!listener) throw new Error("Snapshot listener was not registered");
    listener(snapshot("/memory/repo/worktree", "open"), { refreshed: true });
    listener(snapshot("/memory/repo/worktree", "merged"), { refreshed: true });
    listener(snapshot("/memory/repo/worktree/.", "merged"), { refreshed: true });
    await flushPromises();
    expect(archived).toEqual(["workspace-269"]);
  });

  test("recovers after a fresh snapshot read fails and retries on the next merge event", async () => {
    const listeners: WorkspaceGitSnapshotUpdatedListener[] = [];
    let attempts = 0;
    const archived: string[] = [];
    const opts = createOptions(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("fresh snapshot failed");
      return snapshot("/memory/repo/worktree", "merged");
    });
    opts.workspaceGitService.onSnapshotUpdated = (next) => {
      listeners.push(next);
      return { unsubscribe: () => {} };
    };
    opts.listActiveWorkspaces = async () => [
      activeWorkspace("workspace-269", "/memory/repo/worktree"),
    ];
    setupAutoArchiveOnMerge(opts, {
      archiveIfSafe: async ({ workspaceId }) => {
        archived.push(workspaceId);
      },
      resolvePath: resolve,
    });
    const listener = listeners[0];
    if (!listener) throw new Error("Snapshot listener was not registered");
    listener(snapshot("/memory/repo/worktree", "open"), { refreshed: true });
    listener(snapshot("/memory/repo/worktree", "merged"), { refreshed: true });
    await flushPromises();
    listener(snapshot("/memory/repo/worktree", "merged"), { refreshed: true });
    await flushPromises();
    expect(attempts).toBe(2);
    expect(archived).toEqual(["workspace-269"]);
  });

  test("returns the live subscription and ignores merged events when disabled", () => {
    const listeners: WorkspaceGitSnapshotUpdatedListener[] = [];
    const getSnapshot = vi.fn(async () => snapshot("/memory/repo/worktree", "merged"));
    const opts = createOptions(getSnapshot);
    opts.daemonConfigStore = createStub<DaemonConfigStore>({
      get: () => ({ autoArchiveAfterMerge: false }),
    });
    let unsubscribeCalls = 0;
    const unsubscribe = () => {
      unsubscribeCalls += 1;
    };
    opts.workspaceGitService.onSnapshotUpdated = (next) => {
      listeners.push(next);
      return { unsubscribe };
    };
    const subscription = setupAutoArchiveOnMerge(opts, {
      archiveIfSafe: async () => {
        throw new Error("archive must not run");
      },
      resolvePath: resolve,
    });
    expect(subscription).toEqual({ unsubscribe });
    const listener = listeners[0];
    if (!listener) throw new Error("Snapshot listener was not registered");
    listener(snapshot("/memory/repo/worktree", "merged"), { refreshed: true });
    expect(getSnapshot).not.toHaveBeenCalled();
    subscription.unsubscribe();
    expect(unsubscribeCalls).toBe(1);
  });
});

function optionsFor(getSnapshot: (cwd: string) => Promise<WorkspaceGitRuntimeSnapshot>) {
  return createOptions(getSnapshot);
}
