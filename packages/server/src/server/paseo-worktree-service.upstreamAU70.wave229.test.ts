import { describe, expect, test } from "vitest";

import { createGitHubService } from "../services/github-service.js";
import { createTempDirSync, removeTempDirSync } from "../test-utils/temp-dir.js";
import type { WorkspaceGitService } from "./workspace-git-service.js";
import {
  attemptFirstAgentBranchAutoName,
  createPaseoWorktree,
  type CreatePaseoWorktreeDeps,
} from "./paseo-worktree-service.js";

function createMemoryWorkspaceGitService(sourceRoot: string): WorkspaceGitService {
  return {
    registerWorkspace: () => ({ unsubscribe: () => {} }),
    observeForge: () => ({ unsubscribe: () => {} }),
    onSnapshotUpdated: () => ({ unsubscribe: () => {} }),
    onSnapshotInvalidated: () => ({ unsubscribe: () => {} }),
    getCheckout: async (cwd) => ({
      cwd,
      isGit: true,
      currentBranch: "main",
      remoteUrl: "https://github.com/acme/repo.git",
      worktreeRoot: sourceRoot,
      isPaseoOwnedWorktree: false,
      mainRepoRoot: null,
    }),
    getGitSnapshot: async () => {
      throw new Error("getGitSnapshot is not used by this test");
    },
    getSnapshot: async () => {
      throw new Error("getSnapshot is not used by this test");
    },
    resolveForge: async () => null,
    getCheckoutDiff: async () => {
      throw new Error("getCheckoutDiff is not used by this test");
    },
    validateBranchRef: async () => {
      throw new Error("validateBranchRef is not used by this test");
    },
    hasLocalBranch: async () => {
      throw new Error("hasLocalBranch is not used by this test");
    },
    suggestBranchesForCwd: async () => {
      throw new Error("suggestBranchesForCwd is not used by this test");
    },
    listStashes: async () => {
      throw new Error("listStashes is not used by this test");
    },
    listWorktrees: async () => [],
    invalidateWorktrees: () => {},
    getProjectSlug: async () => {
      throw new Error("getProjectSlug is not used by this test");
    },
    resolveRepoRoot: async () => {
      throw new Error("resolveRepoRoot is not used by this test");
    },
    resolveRepoRemoteUrl: async () => {
      throw new Error("resolveRepoRemoteUrl is not used by this test");
    },
    refresh: async () => {},
    requestWorkingTreeWatch: async () => {
      throw new Error("requestWorkingTreeWatch is not used by this test");
    },
    scheduleRefreshForCwd: () => {},
    onWorkspaceStateMayHaveChanged: () => {},
    markUnwatchedStateStale: () => {},
    invalidateForge: () => {},
    getMetrics: () => {
      throw new Error("getMetrics is not used by this test");
    },
    dispose: async () => {},
  };
}

function createPlanningDeps(sourceRoot: string): CreatePaseoWorktreeDeps {
  return {
    github: createGitHubService({ resolveGhPath: async () => null }),
    workspaceGitService: createMemoryWorkspaceGitService(sourceRoot),
    workspaceProvisioning: {
      createWorkspaceForWorktree: async () => {
        throw new Error("workspace provisioning must not run");
      },
    },
  };
}

describe("paseo-worktree-service upstream AU Wave229", () => {
  test("rejects a workspace cwd outside the source checkout before worktree creation", async () => {
    const deps = createPlanningDeps("/memory/source");

    await expect(
      createPaseoWorktree({ cwd: "/memory/other", worktreeSlug: "feature" }, deps),
    ).rejects.toThrow("Workspace cwd is outside its source worktree: /memory/other");
  });

  test("does not attempt branch auto-naming when there is no first-agent context", async () => {
    const result = await attemptFirstAgentBranchAutoName({
      cwd: "/memory/worktree",
      firstAgentContext: undefined,
      generateBranchNameFromContext: async () => "unused",
    });

    expect(result).toEqual({ attempted: false, renamed: false, branchName: null });
  });

  test("does not attempt branch auto-naming when the context has no usable seed", async () => {
    const result = await attemptFirstAgentBranchAutoName({
      cwd: "/memory/worktree",
      firstAgentContext: { prompt: "" },
      generateBranchNameFromContext: async () => "unused",
    });

    expect(result).toEqual({ attempted: false, renamed: false, branchName: null });
  });

  test("fails closed when worktree metadata cannot be read", async () => {
    const root = createTempDirSync("paseo-worktree-service-wave229-", { cleanup: "manual" });
    try {
      const result = await attemptFirstAgentBranchAutoName({
        cwd: root,
        firstAgentContext: { prompt: "Investigate checkout" },
        generateBranchNameFromContext: async () => "generated-branch",
      });

      expect(result).toEqual({ attempted: false, renamed: false, branchName: null });
    } finally {
      removeTempDirSync(root);
    }
  });
});
