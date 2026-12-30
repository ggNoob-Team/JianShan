import { mkdir, stat } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import type {
  WorkspaceGitRuntimeSnapshot,
  WorkspaceGitService,
} from "../../workspace-git-service.js";
import {
  FileBackedProjectRegistry,
  FileBackedWorkspaceRegistry,
} from "../../workspace-registry.js";
import {
  createWorkspaceProvisioningService,
  type WorkspaceProvisioningService,
} from "./workspace-provisioning-service.js";

const ARCHIVED_AT = "2026-12-28T00:00:00.000Z";

let root: string;
let workspaceRegistry: FileBackedWorkspaceRegistry;
let projectRegistry: FileBackedProjectRegistry;
let provisioning: WorkspaceProvisioningService;

async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isDirectory();
  } catch {
    return false;
  }
}

function offlineWorkspaceGitService(): Pick<WorkspaceGitService, "getCheckout" | "getSnapshot"> {
  return {
    getCheckout: async (cwd: string) => ({
      cwd,
      isGit: false,
      currentBranch: null,
      remoteUrl: null,
      worktreeRoot: null,
      isPaseoOwnedWorktree: false,
      mainRepoRoot: null,
    }),
    getSnapshot: async (cwd: string): Promise<WorkspaceGitRuntimeSnapshot> => ({
      cwd,
      git: {
        isGit: false,
        repoRoot: null,
        mainRepoRoot: null,
        worktreeRelativeCwd: null,
        currentBranch: null,
        remoteUrl: null,
        isPaseoOwnedWorktree: false,
        isDirty: null,
        baseRef: null,
        defaultBaseRef: null,
        baseRefBranch: null,
        aheadBehind: null,
        upstreamRef: null,
        aheadOfOrigin: null,
        behindOfOrigin: null,
        upstreamState: "none",
        hasRemote: false,
        pullRemote: null,
        pushRemote: null,
        firstPushRemote: null,
        diffStat: null,
      },
      forge: {
        featuresEnabled: false,
        authState: "no_remote",
        pullRequest: null,
        error: null,
      },
    }),
  };
}

beforeEach(async () => {
  root = await createTempDir("workspace-provisioning-upstream-ap70-", { cleanup: "manual" });
  workspaceRegistry = new FileBackedWorkspaceRegistry(
    path.join(root, "projects", "workspaces.json"),
    createTestLogger(),
  );
  projectRegistry = new FileBackedProjectRegistry(
    path.join(root, "projects", "projects.json"),
    createTestLogger(),
  );
  await workspaceRegistry.initialize();
  await projectRegistry.initialize();
  provisioning = createWorkspaceProvisioningService({
    paseoHome: root,
    unarchiveWorkspaceAgents: async () => {},
    workspaceRegistry,
    projectRegistry,
    workspaceGitService: offlineWorkspaceGitService(),
    isDirectory,
    logger: createTestLogger(),
  });
});

afterEach(async () => {
  await removeTempDir(root);
});

describe("workspace provisioning upstream AP70", () => {
  test("provisions a real workspace and seeds its title after a successful import", async () => {
    const cwd = path.join(root, "successful-import");
    await mkdir(cwd);

    const result = await provisioning.runInImportWorkspace(
      { cwd },
      async (workspace) => ({
        workspaceId: workspace.workspaceId,
        cwd: workspace.cwd,
        providerName: "offline-provider",
      }),
      { resolveTitle: (value) => `  ${value.providerName}  ` },
    );

    expect(result.value).toEqual({
      workspaceId: expect.any(String),
      cwd,
      providerName: "offline-provider",
    });
    expect(result.createdWorkspace).toMatchObject({
      workspaceId: result.value.workspaceId,
      cwd,
      kind: "directory",
      title: "offline-provider",
      archivedAt: null,
    });
    expect(await workspaceRegistry.listAll()).toEqual([
      expect.objectContaining({
        workspaceId: result.value.workspaceId,
        cwd,
        title: "offline-provider",
        projectId: expect.any(String),
      }),
    ]);
    expect(await projectRegistry.list()).toEqual([
      expect.objectContaining({ rootPath: cwd, kind: "non_git", archivedAt: null }),
    ]);
  });

  test("releases a newly provisioned workspace and project on provider failure", async () => {
    const cwd = path.join(root, "failed-import");
    await mkdir(cwd);
    const failure = new Error("offline provider failed");

    await expect(
      provisioning.runInImportWorkspace({ cwd }, async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);

    expect(await workspaceRegistry.listAll()).toEqual([]);
    expect(await projectRegistry.list()).toEqual([]);
    expect(await isDirectory(cwd)).toBe(true);
  });

  test("releases a newly provisioned workspace and project on cancellation", async () => {
    const cwd = path.join(root, "cancelled-import");
    await mkdir(cwd);
    const cancellation = new Error("offline provider cancelled");
    cancellation.name = "AbortError";

    await expect(
      provisioning.runInImportWorkspace({ cwd }, async () => {
        throw cancellation;
      }),
    ).rejects.toBe(cancellation);

    expect(await workspaceRegistry.listAll()).toEqual([]);
    expect(await projectRegistry.list()).toEqual([]);
    expect(await isDirectory(cwd)).toBe(true);
  });

  test("repeated requests reuse one active workspace and never duplicate its project", async () => {
    const cwd = path.join(root, "repeated-import");
    await mkdir(cwd);

    const first = await provisioning.runInImportWorkspace({ cwd }, async (workspace) => ({
      workspaceId: workspace.workspaceId,
      attempt: 1,
    }));
    const second = await provisioning.runInImportWorkspace(
      { cwd, requestedWorkspaceId: first.value.workspaceId },
      async (workspace) => ({
        workspaceId: workspace.workspaceId,
        attempt: 2,
      }),
    );

    expect(first.createdWorkspace).toMatchObject({ workspaceId: first.value.workspaceId, cwd });
    expect(second).toEqual({
      value: { workspaceId: first.value.workspaceId, attempt: 2 },
      createdWorkspace: null,
    });
    expect(await workspaceRegistry.listAll()).toEqual([
      expect.objectContaining({ workspaceId: first.value.workspaceId, cwd }),
    ]);
    expect(await projectRegistry.list()).toHaveLength(1);
  });

  test("retries after release and restores an archived workspace without changing its id", async () => {
    const cwd = path.join(root, "recovery-import");
    await mkdir(cwd);
    const failure = new Error("transient provider failure");

    await expect(
      provisioning.runInImportWorkspace({ cwd }, async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(await workspaceRegistry.listAll()).toEqual([]);
    expect(await projectRegistry.list()).toEqual([]);

    const created = await provisioning.runInImportWorkspace({ cwd }, async (workspace) => ({
      workspaceId: workspace.workspaceId,
      phase: "retried",
    }));
    const workspaceId = created.value.workspaceId;
    expect(created.createdWorkspace).toMatchObject({ workspaceId, cwd, archivedAt: null });

    await workspaceRegistry.archive(workspaceId, ARCHIVED_AT);
    const recovered = await provisioning.runInImportWorkspace({ cwd }, async (workspace) => ({
      workspaceId: workspace.workspaceId,
      archivedAt: workspace.archivedAt,
      phase: "recovered",
    }));

    expect(recovered).toEqual({
      value: { workspaceId, archivedAt: null, phase: "recovered" },
      createdWorkspace: null,
    });
    expect(await workspaceRegistry.listAll()).toEqual([
      expect.objectContaining({ workspaceId, cwd, archivedAt: null }),
    ]);
    expect(await projectRegistry.list()).toHaveLength(1);
  });
});
