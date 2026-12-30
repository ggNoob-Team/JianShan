import { describe, expect, test, vi } from "vitest";

const mockMetadata = vi.hoisted<{ fail: boolean; writes: string[] }>(() => ({
  fail: true,
  writes: [],
}));

vi.mock("../utils/path.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../utils/path.js")>();
  return {
    ...original,
    createRealpathAwarePathMatcher: (root: string) => (candidate: string) => candidate === root,
  };
});

vi.mock("../utils/worktree-metadata.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../utils/worktree-metadata.js")>();
  return {
    ...original,
    setPaseoWorktreeUntrustedSource: async (root: string, _source: null) => {
      mockMetadata.writes.push(root);
      if (mockMetadata.fail) throw new Error("metadata write failed");
      return true;
    },
  };
});

import type { PersistedWorkspaceRecord } from "./workspace-registry.js";
import {
  assertWorkspaceAutomationAllowed,
  assertWorkspaceAutomationAllowedForWorkspace,
  clearWorkspaceAutomationBlock,
  formatWorkspaceAutomationBlockedMessage,
  isCheckoutUntrusted,
  WorkspaceAutomationBlockedError,
} from "./workspace-automation-gate.js";

const source = {
  kind: "change_request" as const,
  forge: "gitlab",
  number: 249,
  headRepository: "contributor/project",
};

function workspace(
  workspaceId: string,
  cwd: string,
  untrustedSource?: PersistedWorkspaceRecord["untrustedSource"],
): PersistedWorkspaceRecord {
  return {
    workspaceId,
    projectId: "project-249",
    cwd,
    kind: "worktree",
    displayName: workspaceId,
    title: null,
    branch: workspaceId,
    baseBranch: "main",
    worktreeRoot: cwd,
    isPaseoOwnedWorktree: true,
    isPaseoOwnedDirectory: false,
    mainRepoRoot: "/memory/repo",
    autoArchivedChangeRequestUrl: null,
    pinnedAt: null,
    metadata: {},
    background: false,
    ...(untrustedSource ? { untrustedSource } : {}),
    createdAt: "2026-12-30T00:00:00.000Z",
    updatedAt: "2026-12-30T00:00:00.000Z",
    archivedAt: null,
  };
}

describe("workspace automation gate upstream AU Wave249", () => {
  test("blocks GitLab MR automation with the public typed error and message", () => {
    expect(formatWorkspaceAutomationBlockedMessage(source)).toBe(
      "Scripts are blocked for MR #249 from contributor/project. Run setup to allow them.",
    );
    expect(() => assertWorkspaceAutomationAllowed(source)).toThrowError(
      new WorkspaceAutomationBlockedError(source),
    );
    expect(() => assertWorkspaceAutomationAllowed(undefined)).not.toThrow();
  });

  test("rejects an unknown workspace before checking automation state", async () => {
    const registry = { get: async () => null };

    await expect(
      assertWorkspaceAutomationAllowedForWorkspace(registry, "missing-workspace"),
    ).rejects.toThrow("Workspace not found: missing-workspace");
  });

  test("allows a trusted workspace and blocks an untrusted workspace through the registry", async () => {
    const records = new Map([
      ["trusted", workspace("trusted", "/memory/trusted")],
      ["untrusted", workspace("untrusted", "/memory/untrusted", source)],
    ]);
    const registry = { get: async (id: string) => records.get(id) ?? null };

    await expect(
      assertWorkspaceAutomationAllowedForWorkspace(registry, "trusted"),
    ).resolves.toBeUndefined();
    await expect(
      assertWorkspaceAutomationAllowedForWorkspace(registry, "untrusted"),
    ).rejects.toMatchObject({
      name: "WorkspaceAutomationBlockedError",
      source,
    });
  });

  test("leaves records unchanged after metadata failure and retries the whole checkout", async () => {
    const checkout = "/memory/repo/worktrees/feature";
    const records = new Map([
      ["workspace-a", workspace("workspace-a", checkout, source)],
      ["workspace-b", workspace("workspace-b", checkout, source)],
      ["workspace-other", workspace("workspace-other", "/memory/other", source)],
    ]);
    const registry = {
      listAll: async () => [...records.values()],
      update: async (
        workspaceId: string,
        updater: (record: PersistedWorkspaceRecord) => PersistedWorkspaceRecord,
      ) => {
        const current = records.get(workspaceId);
        if (!current) return null;
        const next = updater(current);
        records.set(workspaceId, next);
        return next;
      },
    };

    mockMetadata.fail = true;
    await expect(
      clearWorkspaceAutomationBlock(registry, "workspace-a", { checkoutPath: checkout }),
    ).rejects.toThrow("metadata write failed");
    expect(records.get("workspace-a")?.untrustedSource).toEqual(source);
    expect(records.get("workspace-b")?.untrustedSource).toEqual(source);
    expect(mockMetadata.writes).toEqual([checkout]);

    mockMetadata.fail = false;
    await expect(
      clearWorkspaceAutomationBlock(registry, "workspace-a", { checkoutPath: checkout }),
    ).resolves.toBe(true);
    expect(records.get("workspace-a")?.untrustedSource).toBeUndefined();
    expect(records.get("workspace-b")?.untrustedSource).toBeUndefined();
    expect(records.get("workspace-other")?.untrustedSource).toEqual(source);
    expect(mockMetadata.writes).toEqual([checkout, checkout]);
  });

  test("keeps untrusted checkout detection isolated to the matching checkout path", async () => {
    const records = [
      workspace("nested-untrusted", "/memory/repo/worktrees/feature", source),
      workspace("other", "/memory/other"),
    ];
    const registry = { listAll: async () => records };

    await expect(isCheckoutUntrusted(registry, "/memory/repo/worktrees/feature")).resolves.toBe(
      true,
    );
    await expect(
      isCheckoutUntrusted(registry, "/memory/repo/worktrees/feature-sibling"),
    ).resolves.toBe(false);
    await expect(isCheckoutUntrusted(registry, "/memory/other")).resolves.toBe(false);
  });
});
