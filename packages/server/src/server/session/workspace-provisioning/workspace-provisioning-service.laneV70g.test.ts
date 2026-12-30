import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import {
  FileBackedProjectRegistry,
  FileBackedWorkspaceRegistry,
} from "../../workspace-registry.js";
import type { ProjectCheckoutLitePayload } from "@getpaseo/protocol/messages";
import type {
  WorkspaceGitRuntimeSnapshot,
  WorkspaceGitService,
} from "../../workspace-git-service.js";
import {
  createWorkspaceProvisioningService,
  type WorkspaceProvisioningService,
} from "./workspace-provisioning-service.js";

let root: string;
let provisioning: WorkspaceProvisioningService;
let workspaceRegistry: FileBackedWorkspaceRegistry;
let projectRegistry: FileBackedProjectRegistry;

async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isDirectory();
  } catch {
    return false;
  }
}

function localWorkspaceGitService(): Pick<WorkspaceGitService, "getCheckout" | "getSnapshot"> {
  const getCheckout = async (cwd: string): Promise<ProjectCheckoutLitePayload> => ({
    cwd,
    isGit: false,
    currentBranch: null,
    remoteUrl: null,
    worktreeRoot: null,
    isPaseoOwnedWorktree: false,
    mainRepoRoot: null,
  });
  const getSnapshot = async (cwd: string): Promise<WorkspaceGitRuntimeSnapshot> => ({
    cwd,
    git: {
      isGit: false,
      repoRoot: null,
      worktreeRelativeCwd: null,
      mainRepoRoot: null,
      currentBranch: null,
      remoteUrl: null,
      isPaseoOwnedWorktree: false,
      isDirty: null,
      baseRef: null,
      defaultBaseRef: null,
      baseRefBranch: null,
      aheadBehind: null,
      upstreamRef: null,
      upstreamState: "none",
      aheadOfOrigin: null,
      behindOfOrigin: null,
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
  });
  return { getCheckout, getSnapshot };
}

beforeEach(async () => {
  root = await createTempDir("workspace-provisioning-lane-v70g-", { cleanup: "manual" });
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
    workspaceGitService: localWorkspaceGitService(),
    isDirectory,
    logger: createTestLogger(),
  });
});

afterEach(async () => {
  await removeTempDir(root);
});

describe("workspace provisioning lane V70g", () => {
  test("keeps project identity host-scoped for the same checkout root", async () => {
    const cwd = path.join(root, "shared-root");
    await mkdir(cwd);
    const projectRegistryA = new FileBackedProjectRegistry(
      path.join(root, "host-a", "projects.json"),
      createTestLogger(),
    );
    const projectRegistryB = new FileBackedProjectRegistry(
      path.join(root, "host-b", "projects.json"),
      createTestLogger(),
    );
    await projectRegistryA.initialize();
    await projectRegistryB.initialize();
    const makeProvisioning = (
      serverId: string,
      isolatedProjectRegistry: FileBackedProjectRegistry,
    ): WorkspaceProvisioningService =>
      createWorkspaceProvisioningService({
        serverId,
        paseoHome: path.join(root, serverId),
        workspaceRegistry,
        projectRegistry: isolatedProjectRegistry,
        workspaceGitService: localWorkspaceGitService(),
        isDirectory,
        unarchiveWorkspaceAgents: async () => {},
        logger: createTestLogger(),
      });

    const hostA = await makeProvisioning(
      "host-a",
      projectRegistryA,
    ).findOrCreateProjectForDirectory(cwd);
    const hostB = await makeProvisioning(
      "host-b",
      projectRegistryB,
    ).findOrCreateProjectForDirectory(cwd);

    expect(hostA.projectKey).not.toBe(hostB.projectKey);
    expect((await projectRegistryA.list()).map((project) => project.projectKey)).toEqual([
      hostA.projectKey,
    ]);
    expect((await projectRegistryB.list()).map((project) => project.projectKey)).toEqual([
      hostB.projectKey,
    ]);
  });

  test("inherits background visibility from the caller and rejects a missing caller", async () => {
    const callerCwd = path.join(root, "caller");
    const childCwd = path.join(root, "child");
    await mkdir(callerCwd);
    await mkdir(childCwd);
    const caller = await provisioning.createWorkspaceForDirectory(callerCwd, "Caller", undefined, {
      background: true,
    });

    const child = await provisioning.createWorkspaceForDirectory(childCwd, "Child", undefined, {
      callerWorkspaceId: caller.workspaceId,
    });

    expect(child.background).toBe(true);
    expect(child.title).toBe("Child");
    await expect(
      provisioning.createWorkspaceForDirectory(path.join(root, "orphan"), null, undefined, {
        callerWorkspaceId: "missing-caller",
      }),
    ).rejects.toThrow("Caller workspace missing-caller not found");
  });

  test("creates a worktree workspace from the source project with durable ownership metadata", async () => {
    const sourceCwd = path.join(root, "source");
    const worktreeCwd = path.join(root, "worktree");
    await mkdir(sourceCwd);
    await mkdir(worktreeCwd);
    const source = await provisioning.createWorkspaceForDirectory(sourceCwd, "Source");

    const created = await provisioning.createWorkspaceForWorktree({
      sourceCwd,
      repoRoot: sourceCwd,
      cwd: worktreeCwd,
      worktreeRoot: worktreeCwd,
      branch: "feature/lane-v70g",
      baseBranch: "main",
      title: "Feature workspace",
      expectsInitialAgent: true,
      untrustedSource: {
        kind: "change_request",
        forge: "github",
        number: 70,
        headRepository: "example/paseo",
      },
      background: true,
    });

    expect(created).toMatchObject({
      projectId: source.projectId,
      cwd: worktreeCwd,
      kind: "worktree",
      title: "Feature workspace",
      branch: "feature/lane-v70g",
      baseBranch: "main",
      worktreeRoot: worktreeCwd,
      mainRepoRoot: sourceCwd,
      background: true,
      untrustedSource: {
        kind: "change_request",
        forge: "github",
        number: 70,
        headRepository: "example/paseo",
      },
    });
    expect((await workspaceRegistry.get(created.workspaceId))?.workspaceId).toBe(
      created.workspaceId,
    );
  });
});
