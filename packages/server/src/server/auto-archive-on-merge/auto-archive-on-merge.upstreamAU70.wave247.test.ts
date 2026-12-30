import pino from "pino";
import { describe, expect, test } from "vitest";

import type { AgentManager } from "../agent/agent-manager.js";
import type { AgentStorage } from "../agent/agent-storage.js";
import type { DaemonConfigStore } from "../daemon-config-store.js";
import type { ProjectConfigStore } from "../../utils/paseo-config-file.js";
import type { TerminalManager } from "../../terminal/terminal-manager.js";
import type { ForgeService } from "../../services/forge-service.js";
import { createStub } from "../test-utils/class-mocks.js";

import { archiveIfSafe, type AutoArchiveArchiveOptions } from "./archive-if-safe.js";
import type {
  WorkspaceGitRuntimeSnapshot,
  WorkspaceGitServiceImpl,
} from "../workspace-git-service.js";

const cwd = "/memory/worktree";

function snapshot(
  overrides: Partial<WorkspaceGitRuntimeSnapshot["git"]> = {},
): WorkspaceGitRuntimeSnapshot {
  return {
    cwd,
    git: {
      isGit: true,
      repoRoot: "/memory/repo",
      mainRepoRoot: "/memory/repo",
      currentBranch: "feature",
      headSha: "sha-1",
      remoteUrl: "https://github.com/acme/repo.git",
      isPaseoOwnedWorktree: true,
      isDirty: false,
      baseRef: "main",
      ...overrides,
      worktreeRelativeCwd: overrides.worktreeRelativeCwd ?? null,
      defaultBaseRef: overrides.defaultBaseRef ?? null,
      baseRefBranch: overrides.baseRefBranch ?? null,
      aheadBehind: overrides.aheadBehind ?? { ahead: 0, behind: 0 },
      upstreamRef: overrides.upstreamRef ?? null,
      aheadOfOrigin: overrides.aheadOfOrigin ?? 0,
      behindOfOrigin: overrides.behindOfOrigin ?? 0,
      upstreamState: overrides.upstreamState ?? "none",
      hasRemote: overrides.hasRemote ?? true,
      pullRemote: overrides.pullRemote ?? "origin",
      pushRemote: overrides.pushRemote ?? "origin",
      firstPushRemote: overrides.firstPushRemote ?? "origin",
      diffStat: overrides.diffStat ?? null,
    },
    forge: {
      featuresEnabled: true,
      authState: "authenticated",
      pullRequest: {
        url: "https://github.com/acme/repo/pull/1",
        title: "Merged",
        state: "merged",
        baseRefName: "main",
        headRefName: "feature",
        headSha: "sha-1",
        isMerged: true,
      },
      error: null,
    },
  };
}

function options(overrides: Partial<AutoArchiveArchiveOptions> = {}): AutoArchiveArchiveOptions {
  return {
    paseoHome: "/memory/paseo",
    daemonConfigStore: createStub<DaemonConfigStore>({
      get: () => ({ autoArchiveAfterMerge: true }),
    }),
    workspaceGitService: createStub<WorkspaceGitServiceImpl>({}),
    projectConfigStore: createStub<ProjectConfigStore>({}),
    github: createStub<ForgeService>({}),
    agentManager: createStub<AgentManager>({}),
    agentStorage: createStub<AgentStorage>({}),
    terminalManager: createStub<TerminalManager>({}),
    findWorkspaceIdForCwd: async () => null,
    listActiveWorkspaces: async () => [],
    getAutoArchivedChangeRequestUrl: async () => null,
    archiveWorkspaceRecord: async () => {},
    markWorkspaceArchiving: () => {},
    clearWorkspaceArchiving: () => {},
    emitWorkspaceUpdatesForWorkspaceIds: async () => {},
    assertWorkspaceAutomationAllowed: async () => {},
    isCheckoutUntrusted: async () => false,
    lifecycle: null,
    ...overrides,
  };
}

describe("auto archive on merge upstream AU Wave247", () => {
  test("rejects dirty, diverged, mismatched-head, errored, and non-merged snapshots safely", async () => {
    const archived: string[] = [];
    const deps = {
      archiveByScope: async () => {
        archived.push("unexpected");
        return {
          status: "archived" as const,
          archivedAt: "now",
          archivedAgentIds: [],
          archivedWorkspaceIds: [],
          removedDirectory: false,
        };
      },
      isPaseoOwnedWorktreeCwd: async () => ({ allowed: true }),
      killTerminalsForWorkspace: async () => {},
    };
    const base = snapshot();
    for (const next of [
      snapshot({ isDirty: true }),
      snapshot({ aheadOfOrigin: 1 }),
      snapshot({ headSha: "different" }),
      { ...base, forge: { ...base.forge, error: { message: "forge failed" } } },
      {
        ...base,
        forge: { ...base.forge, pullRequest: { ...base.forge.pullRequest!, isMerged: false } },
      },
    ]) {
      await archiveIfSafe({
        workspaceId: "workspace",
        snapshot: next,
        options: options(),
        log: pino({ level: "silent" }),
        deps,
      });
    }
    expect(archived).toEqual([]);
  });

  test("archives a safe owned snapshot and records the merged URL", async () => {
    const calls: unknown[] = [];
    const deps = {
      archiveByScope: async (archiveInput: unknown) => {
        calls.push(archiveInput);
        return {
          status: "archived" as const,
          archivedAt: "now",
          archivedAgentIds: [],
          archivedWorkspaceIds: [],
          removedDirectory: false,
        };
      },
      isPaseoOwnedWorktreeCwd: async () => ({ allowed: true }),
      killTerminalsForWorkspace: async () => {},
    };
    await archiveIfSafe({
      workspaceId: "workspace",
      snapshot: snapshot(),
      options: options(),
      log: pino({ level: "silent" }),
      deps,
    });
    expect(calls).toHaveLength(1);
  });

  test("skips already auto-archived URLs and unowned worktrees", async () => {
    const calls: string[] = [];
    const baseDeps = {
      archiveByScope: async () => {
        calls.push("archive");
        return {
          status: "archived" as const,
          archivedAt: "now",
          archivedAgentIds: [],
          archivedWorkspaceIds: [],
          removedDirectory: false,
        };
      },
      killTerminalsForWorkspace: async () => {},
    };
    await archiveIfSafe({
      workspaceId: "workspace",
      snapshot: snapshot(),
      options: options({
        getAutoArchivedChangeRequestUrl: async () => "https://github.com/acme/repo/pull/1",
      }),
      log: pino({ level: "silent" }),
      deps: { ...baseDeps, isPaseoOwnedWorktreeCwd: async () => ({ allowed: true }) },
    });
    await archiveIfSafe({
      workspaceId: "workspace",
      snapshot: snapshot(),
      options: options(),
      log: pino({ level: "silent" }),
      deps: { ...baseDeps, isPaseoOwnedWorktreeCwd: async () => ({ allowed: false }) },
    });
    expect(calls).toEqual([]);
  });
});
