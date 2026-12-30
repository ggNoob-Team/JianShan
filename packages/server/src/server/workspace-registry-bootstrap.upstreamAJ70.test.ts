import { readFile, mkdir } from "node:fs/promises";
import path from "node:path";

import pino from "pino";
import { describe, expect, test } from "vitest";

import type { StoredAgentRecord } from "./agent/agent-storage.js";
import type { WorkspaceGitService } from "./workspace-git-service.js";
import { AgentStorage } from "./agent/agent-storage.js";
import { createTempDir } from "../test-utils/temp-dir.js";
import { bootstrapWorkspaceRegistries } from "./workspace-registry-bootstrap.js";
import { FileBackedProjectRegistry, FileBackedWorkspaceRegistry } from "./workspace-registry.js";
import { workspaceRegistryFiles } from "./workspace-registry-storage.js";

const logger = pino({ level: "silent" });
const updatedAt = "2026-12-29T12:00:00.000Z";

interface BootstrapHarness {
  paseoHome: string;
  projectRoot: string;
}

function openRegistries(harness: BootstrapHarness) {
  const files = workspaceRegistryFiles(harness.paseoHome);
  return {
    agentStorage: new AgentStorage(path.join(harness.paseoHome, "agents"), logger),
    projectRegistry: new FileBackedProjectRegistry(
      path.join(harness.paseoHome, "projects", "projects.json"),
      logger,
    ),
    workspaceRegistry: new FileBackedWorkspaceRegistry(files.filePath, logger, {
      legacyFilePath: files.legacyFilePath,
    }),
  };
}

async function createHarness(prefix: string): Promise<BootstrapHarness> {
  const home = await createTempDir(prefix);
  const paseoHome = path.join(home, ".paseo");
  const projectRoot = path.join(home, "project");
  await mkdir(projectRoot, { recursive: true });
  return { paseoHome, projectRoot };
}

function createAgent(input: {
  id: string;
  cwd: string;
  createdAt: string;
  updatedAt: string;
  lastActivityAt?: string;
  archivedAt?: string;
}): StoredAgentRecord {
  return {
    id: input.id,
    provider: "codex",
    cwd: input.cwd,
    createdAt: input.createdAt,
    updatedAt: input.updatedAt,
    ...(input.lastActivityAt ? { lastActivityAt: input.lastActivityAt } : {}),
    lastUserMessageAt: null,
    title: null,
    labels: {},
    metadata: {},
    lastStatus: "idle",
    lastModeId: null,
    config: null,
    runtimeInfo: { provider: "codex", sessionId: null },
    persistence: null,
    archivedAt: input.archivedAt ?? null,
  };
}

const memoryWorkspaceGitService: WorkspaceGitService = {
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
    throw new Error("getGitSnapshot is not used by bootstrap tests");
  },
  getSnapshot: async () => {
    throw new Error("getSnapshot is not used by bootstrap tests");
  },
  resolveForge: async () => {
    throw new Error("resolveForge is not used by bootstrap tests");
  },
  getCheckoutDiff: async () => {
    throw new Error("getCheckoutDiff is not used by bootstrap tests");
  },
  validateBranchRef: async () => {
    throw new Error("validateBranchRef is not used by bootstrap tests");
  },
  hasLocalBranch: async () => {
    throw new Error("hasLocalBranch is not used by bootstrap tests");
  },
  suggestBranchesForCwd: async () => {
    throw new Error("suggestBranchesForCwd is not used by bootstrap tests");
  },
  listStashes: async () => {
    throw new Error("listStashes is not used by bootstrap tests");
  },
  listWorktrees: async () => {
    throw new Error("listWorktrees is not used by bootstrap tests");
  },
  invalidateWorktrees: () => {},
  getProjectSlug: async () => {
    throw new Error("getProjectSlug is not used by bootstrap tests");
  },
  resolveRepoRoot: async () => {
    throw new Error("resolveRepoRoot is not used by bootstrap tests");
  },
  resolveRepoRemoteUrl: async () => {
    throw new Error("resolveRepoRemoteUrl is not used by bootstrap tests");
  },
  refresh: async () => {},
  requestWorkingTreeWatch: async () => {
    throw new Error("requestWorkingTreeWatch is not used by bootstrap tests");
  },
  scheduleRefreshForCwd: () => {},
  onWorkspaceStateMayHaveChanged: () => {},
  markUnwatchedStateStale: () => {},
  invalidateForge: () => {},
  getMetrics: () => {
    throw new Error("getMetrics is not used by bootstrap tests");
  },
  dispose: async () => {},
};

async function bootstrap(
  harness: BootstrapHarness,
  registries: ReturnType<typeof openRegistries>,
): Promise<void> {
  await bootstrapWorkspaceRegistries({
    paseoHome: harness.paseoHome,
    agentStorage: registries.agentStorage,
    projectRegistry: registries.projectRegistry,
    workspaceRegistry: registries.workspaceRegistry,
    workspaceGitService: memoryWorkspaceGitService,
    logger,
  });
}

describe("workspace registry bootstrap upstream behavior", () => {
  test("loads persisted agents and materializes registries through fresh instances", async () => {
    const harness = await createHarness("paseo-bootstrap-real-load-");
    const seeded = openRegistries(harness);
    await seeded.agentStorage.initialize();
    await seeded.agentStorage.upsert(
      createAgent({
        id: "agent-real-load",
        cwd: harness.projectRoot,
        createdAt: "2026-12-28T00:00:00.000Z",
        updatedAt: updatedAt,
        lastActivityAt: updatedAt,
      }),
    );

    const loaded = openRegistries(harness);
    await bootstrap(harness, loaded);

    const projects = await loaded.projectRegistry.list();
    const workspaces = await loaded.workspaceRegistry.listAll();
    expect(projects).toHaveLength(1);
    expect(workspaces).toHaveLength(1);
    expect(workspaces[0]).toMatchObject({
      cwd: harness.projectRoot,
      projectId: projects[0]?.projectId,
    });
    expect((await loaded.agentStorage.get("agent-real-load"))?.workspaceId).toBe(
      workspaces[0]?.workspaceId,
    );
  });

  test("is idempotent across a daemon restart after both registry files are materialized", async () => {
    const harness = await createHarness("paseo-bootstrap-restart-");
    const seeded = openRegistries(harness);
    await seeded.agentStorage.initialize();
    await seeded.agentStorage.upsert(
      createAgent({
        id: "agent-restart",
        cwd: harness.projectRoot,
        createdAt: "2026-12-27T00:00:00.000Z",
        updatedAt: updatedAt,
        lastActivityAt: updatedAt,
      }),
    );

    const first = openRegistries(harness);
    await bootstrap(harness, first);
    const files = workspaceRegistryFiles(harness.paseoHome);
    const firstProjectsFile = await readFile(
      path.join(harness.paseoHome, "projects", "projects.json"),
      "utf8",
    );
    const firstWorkspacesFile = await readFile(files.filePath, "utf8");
    const firstProjects = await first.projectRegistry.list();
    const firstWorkspaces = await first.workspaceRegistry.listAll();

    const restarted = openRegistries(harness);
    await bootstrap(harness, restarted);

    expect(await restarted.projectRegistry.list()).toEqual(firstProjects);
    expect(await restarted.workspaceRegistry.listAll()).toEqual(firstWorkspaces);
    expect(await readFile(path.join(harness.paseoHome, "projects", "projects.json"), "utf8")).toBe(
      firstProjectsFile,
    );
    expect(await readFile(files.filePath, "utf8")).toBe(firstWorkspacesFile);
  });

  test("uses surviving update metadata when a legacy agent lost activity timestamps", async () => {
    const harness = await createHarness("paseo-bootstrap-missing-info-");
    const registries = openRegistries(harness);
    await registries.agentStorage.initialize();
    await registries.agentStorage.upsert(
      createAgent({
        id: "agent-missing-activity",
        cwd: harness.projectRoot,
        createdAt: "",
        updatedAt: updatedAt,
      }),
    );

    await bootstrap(harness, registries);

    const workspace = (await registries.workspaceRegistry.listAll())[0];
    expect(workspace).toMatchObject({
      cwd: harness.projectRoot,
      createdAt: updatedAt,
      updatedAt,
    });
  });

  test("isolates managed workspace agents from ordinary project materialization", async () => {
    const harness = await createHarness("paseo-bootstrap-isolation-");
    const managedCwd = path.join(harness.paseoHome, "workspaces", "wks_managed");
    await mkdir(managedCwd, { recursive: true });
    const registries = openRegistries(harness);
    await registries.agentStorage.initialize();
    await registries.agentStorage.upsert(
      createAgent({
        id: "agent-ordinary",
        cwd: harness.projectRoot,
        createdAt: "2026-12-28T00:00:00.000Z",
        updatedAt: updatedAt,
        lastActivityAt: updatedAt,
      }),
    );
    await registries.agentStorage.upsert(
      createAgent({
        id: "agent-managed",
        cwd: managedCwd,
        createdAt: "2026-12-28T00:00:00.000Z",
        updatedAt: updatedAt,
        lastActivityAt: updatedAt,
      }),
    );

    await bootstrap(harness, registries);

    expect((await registries.projectRegistry.list()).map((project) => project.rootPath)).toEqual([
      harness.projectRoot,
    ]);
    expect(
      (await registries.workspaceRegistry.listAll()).map((workspace) => workspace.cwd),
    ).toEqual([harness.projectRoot]);
    expect((await registries.agentStorage.get("agent-managed"))?.workspaceId).toBeUndefined();
    expect((await registries.agentStorage.get("agent-ordinary"))?.workspaceId).toMatch(
      /^wks_[0-9a-f]{16}$/,
    );
  });
});
