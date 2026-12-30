import pino from "pino";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { ProjectCheckoutLitePayload } from "@getpaseo/protocol/messages";
import type {
  PersistedProjectRecord,
  PersistedWorkspaceRecord,
  ProjectMutation,
  ProjectRegistry,
  WorkspaceMutation,
  WorkspaceRegistry,
} from "./workspace-registry.js";
import {
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
} from "./workspace-registry.js";
import { deriveProjectKey } from "./project-key.js";
import {
  WorkspaceReconciliationService,
  type ProjectRootWatch,
  type ReconciliationClock,
  type ReconciliationTimer,
} from "./workspace-reconciliation-service.js";

const timestamp = "2026-12-30T00:00:00.000Z";
const silentLogger = pino({ level: "silent" });

function checkout(cwd: string): ProjectCheckoutLitePayload {
  return {
    cwd,
    isGit: false,
    currentBranch: null,
    remoteUrl: null,
    worktreeRoot: null,
    isPaseoOwnedWorktree: false,
    mainRepoRoot: null,
  };
}

function gitCheckout(
  cwd: string,
  input: {
    currentBranch: string | null;
    remoteUrl: string | null;
    worktreeRoot: string;
    mainRepoRoot?: string | null;
  },
): ProjectCheckoutLitePayload {
  return {
    cwd,
    isGit: true,
    currentBranch: input.currentBranch,
    remoteUrl: input.remoteUrl,
    worktreeRoot: input.worktreeRoot,
    isPaseoOwnedWorktree: false,
    mainRepoRoot: input.mainRepoRoot ?? null,
  };
}

class MemoryRegistries {
  readonly projects = new Map<string, PersistedProjectRecord>();
  readonly workspaces = new Map<string, PersistedWorkspaceRecord>();
  private readonly projectListeners = new Set<
    (mutation: ProjectMutation) => void | Promise<void>
  >();
  private readonly workspaceListeners = new Set<
    (mutation: WorkspaceMutation) => void | Promise<void>
  >();

  readonly projectRegistry: ProjectRegistry = {
    initialize: async () => {},
    existsOnDisk: async () => true,
    list: async () => [...this.projects.values()],
    get: async (projectId) => this.projects.get(projectId) ?? null,
    getOrCreateActiveByRoot: async (input) => {
      const current = [...this.projects.values()].find(
        (project) => !project.archivedAt && project.rootPath === input.rootPath,
      );
      if (current) return current;
      const createdProject = createPersistedProjectRecord({
        projectId: `project-${this.projects.size + 1}`,
        rootPath: input.rootPath,
        kind: input.kind,
        displayName: input.displayName,
        projectKey: input.projectKey ?? null,
        createdAt: input.timestamp,
        updatedAt: input.timestamp,
      });
      this.projects.set(createdProject.projectId, createdProject);
      await this.emitProject({
        kind: "upsert",
        projectId: createdProject.projectId,
        project: createdProject,
      });
      return createdProject;
    },
    upsert: async (projectRecord) => {
      this.projects.set(projectRecord.projectId, projectRecord);
      await this.emitProject({
        kind: "upsert",
        projectId: projectRecord.projectId,
        project: projectRecord,
      });
    },
    update: async (projectId, updater) => {
      const current = this.projects.get(projectId);
      if (!current) return null;
      const updated = updater(current);
      this.projects.set(projectId, updated);
      await this.emitProject({ kind: "upsert", projectId, project: updated });
      return updated;
    },
    archive: async (projectId, archivedAt) => {
      const current = this.projects.get(projectId);
      if (!current || current.archivedAt) return;
      const archived = { ...current, archivedAt, updatedAt: archivedAt };
      this.projects.set(projectId, archived);
      await this.emitProject({ kind: "archive", projectId, project: archived });
    },
    remove: async (projectId) => {
      this.projects.delete(projectId);
      await this.emitProject({ kind: "remove", projectId, project: null });
    },
    subscribeToMutations: (listener) => {
      this.projectListeners.add(listener);
      return () => this.projectListeners.delete(listener);
    },
  };

  readonly workspaceRegistry: WorkspaceRegistry = {
    initialize: async () => {},
    existsOnDisk: async () => true,
    listAll: async () => [...this.workspaces.values()],
    listActive: async () =>
      [...this.workspaces.values()].filter((workspaceRecord) => !workspaceRecord.archivedAt),
    get: async (workspaceId) => this.workspaces.get(workspaceId) ?? null,
    update: async (workspaceId, updater) => {
      const current = this.workspaces.get(workspaceId);
      if (!current) return null;
      const updated = updater(current);
      this.workspaces.set(workspaceId, updated);
      await this.emitWorkspace({ kind: "upsert", workspaceId, workspace: updated });
      return updated;
    },
    upsert: async (workspaceRecord) => {
      this.workspaces.set(workspaceRecord.workspaceId, workspaceRecord);
      await this.emitWorkspace({
        kind: "upsert",
        workspaceId: workspaceRecord.workspaceId,
        workspace: workspaceRecord,
      });
    },
    archive: async (workspaceId, archivedAt) => {
      const current = this.workspaces.get(workspaceId);
      if (!current || current.archivedAt) return false;
      const archived = { ...current, archivedAt, updatedAt: archivedAt };
      this.workspaces.set(workspaceId, archived);
      await this.emitWorkspace({ kind: "archive", workspaceId, workspace: archived });
      return true;
    },
    remove: async (workspaceId) => {
      const current = this.workspaces.get(workspaceId) ?? null;
      this.workspaces.delete(workspaceId);
      await this.emitWorkspace({ kind: "remove", workspaceId, workspace: current });
    },
    subscribeToMutations: (listener) => {
      this.workspaceListeners.add(listener);
      return () => this.workspaceListeners.delete(listener);
    },
  };

  async emitProject(mutation: ProjectMutation): Promise<void> {
    await Promise.all([...this.projectListeners].map((listener) => listener(mutation)));
  }

  async emitWorkspace(mutation: WorkspaceMutation): Promise<void> {
    await Promise.all([...this.workspaceListeners].map((listener) => listener(mutation)));
  }
}

class MemoryClock implements ReconciliationClock {
  readonly timeouts: Array<{ callback: () => void | Promise<void>; timer: MemoryTimer }> = [];
  readonly intervals: Array<{ callback: () => void | Promise<void>; timer: MemoryTimer }> = [];

  setTimeout(callback: () => void | Promise<void>): ReconciliationTimer {
    const timer = new MemoryTimer();
    this.timeouts.push({ callback, timer });
    return timer;
  }

  clearTimeout(timer: ReconciliationTimer): void {
    (timer as MemoryTimer).cleared = true;
  }

  setInterval(callback: () => void | Promise<void>): ReconciliationTimer {
    const timer = new MemoryTimer();
    this.intervals.push({ callback, timer });
    return timer;
  }

  clearInterval(timer: ReconciliationTimer): void {
    (timer as MemoryTimer).cleared = true;
  }
}

class MemoryTimer implements ReconciliationTimer {
  cleared = false;
  unrefCalled = false;

  unref(): void {
    this.unrefCalled = true;
  }
}

class MemoryCheckoutService {
  readonly reads: string[] = [];
  readonly values = new Map<string, ProjectCheckoutLitePayload>();
  readonly failures = new Set<string>();

  readonly service = {
    getCheckout: async (cwd: string): Promise<ProjectCheckoutLitePayload> => {
      this.reads.push(cwd);
      if (this.failures.has(cwd)) throw new Error(`checkout failed: ${cwd}`);
      return this.values.get(cwd) ?? checkout(cwd);
    },
  };
}

function makeProject(input: {
  projectId: string;
  rootPath: string;
  kind?: "git" | "non_git";
}): PersistedProjectRecord {
  return createPersistedProjectRecord({
    projectId: input.projectId,
    rootPath: input.rootPath,
    kind: input.kind ?? "non_git",
    displayName: input.projectId,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
}

function makeWorkspace(input: {
  workspaceId: string;
  projectId: string | null;
  cwd: string;
  kind?: "local_checkout" | "worktree" | "directory";
  isPaseoOwnedDirectory?: boolean;
}): PersistedWorkspaceRecord {
  return createPersistedWorkspaceRecord({
    workspaceId: input.workspaceId,
    projectId: input.projectId,
    cwd: input.cwd,
    kind: input.kind ?? "directory",
    displayName: input.workspaceId,
    isPaseoOwnedDirectory: input.isPaseoOwnedDirectory,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
}

let registries: MemoryRegistries;

beforeEach(() => {
  registries = new MemoryRegistries();
});

afterEach(() => {
  registries = new MemoryRegistries();
});

describe("WorkspaceReconciliationService upstream AP70 wave201", () => {
  test("archives a missing workspace, updates reachable Git metadata, and releases all callbacks", async () => {
    const projectRoot = "/memory/project";
    const liveCwd = "/memory/project/live";
    const missingCwd = "/memory/project/missing";
    const currentProject = makeProject({ projectId: "project-1", rootPath: projectRoot });
    const liveWorkspace = makeWorkspace({
      workspaceId: "workspace-live",
      projectId: currentProject.projectId,
      cwd: liveCwd,
    });
    const missingWorkspace = makeWorkspace({
      workspaceId: "workspace-missing",
      projectId: currentProject.projectId,
      cwd: missingCwd,
    });
    registries.projects.set(currentProject.projectId, currentProject);
    registries.workspaces.set(liveWorkspace.workspaceId, liveWorkspace);
    registries.workspaces.set(missingWorkspace.workspaceId, missingWorkspace);

    const git = new MemoryCheckoutService();
    git.values.set(
      projectRoot,
      gitCheckout(projectRoot, {
        currentBranch: "main",
        remoteUrl: "https://example.invalid/acme/project.git",
        worktreeRoot: projectRoot,
      }),
    );
    git.values.set(
      liveCwd,
      gitCheckout(liveCwd, {
        currentBranch: "feature/reconciled",
        remoteUrl: "https://example.invalid/acme/project.git",
        worktreeRoot: liveCwd,
      }),
    );
    const archived: string[] = [];
    const callbackChanges: Array<unknown> = [];
    const service = new WorkspaceReconciliationService({
      serverId: "memory-host",
      projectRegistry: registries.projectRegistry,
      workspaceRegistry: registries.workspaceRegistry,
      workspaceGitService: git.service,
      logger: silentLogger,
      inspectDirectory: async (target) =>
        target === projectRoot || target === liveCwd ? "directory" : "missing",
      onWorkspaceArchived: (workspaceId) => {
        archived.push(workspaceId);
      },
      onChanges: (changes) => {
        callbackChanges.push(changes);
      },
    });

    const result = await service.runOnce();

    expect(result.changesApplied).toHaveLength(3);
    expect(result.changesApplied).toEqual(
      expect.arrayContaining([
        {
          kind: "workspace_archived",
          workspaceId: "workspace-missing",
          directory: missingCwd,
          reason: "directory_missing",
        },
        {
          kind: "project_updated",
          projectId: currentProject.projectId,
          directory: projectRoot,
          fields: {
            kind: "git",
            projectKey: deriveProjectKey({
              rootPath: projectRoot,
              remoteUrl: "https://example.invalid/acme/project.git",
              worktreeRoot: projectRoot,
              mainRepoRoot: null,
              serverId: "memory-host",
            }),
          },
        },
        {
          kind: "workspace_updated",
          workspaceId: "workspace-live",
          directory: liveCwd,
          fields: {
            kind: "local_checkout",
            branch: "feature/reconciled",
            worktreeRoot: liveCwd,
          },
        },
      ]),
    );
    expect(archived).toEqual(["workspace-missing"]);
    expect(callbackChanges).toEqual([result.changesApplied]);
    expect(registries.projects.get(currentProject.projectId)).toMatchObject({
      kind: "git",
      projectKey: deriveProjectKey({
        rootPath: projectRoot,
        remoteUrl: "https://example.invalid/acme/project.git",
        worktreeRoot: projectRoot,
        mainRepoRoot: null,
        serverId: "memory-host",
      }),
    });
    expect(registries.workspaces.get("workspace-live")).toMatchObject({
      kind: "local_checkout",
      branch: "feature/reconciled",
      worktreeRoot: liveCwd,
      archivedAt: null,
    });
    expect(registries.workspaces.get("workspace-missing")?.archivedAt).toBeTypeOf("string");
    expect(git.reads).toEqual([projectRoot, liveCwd]);
    service.dispose();
  });

  test("withholds a missing workspace while its project is unavailable, then archives it after recovery", async () => {
    const projectRoot = "/memory/unmounted/project";
    const missingCwd = "/memory/unmounted/project/workspace";
    const currentProject = makeProject({ projectId: "project-unmounted", rootPath: projectRoot });
    const missingWorkspace = makeWorkspace({
      workspaceId: "workspace-unmounted",
      projectId: currentProject.projectId,
      cwd: missingCwd,
    });
    registries.projects.set(currentProject.projectId, currentProject);
    registries.workspaces.set(missingWorkspace.workspaceId, missingWorkspace);
    let projectReachable = false;
    const archived: string[] = [];
    const service = new WorkspaceReconciliationService({
      projectRegistry: registries.projectRegistry,
      workspaceRegistry: registries.workspaceRegistry,
      logger: silentLogger,
      inspectDirectory: async (target) => {
        if (target === projectRoot) return projectReachable ? "directory" : "missing";
        return "missing";
      },
      onWorkspaceArchived: (workspaceId) => {
        archived.push(workspaceId);
      },
    });

    const unavailable = await service.runOnce();
    expect(unavailable.changesApplied).toEqual([]);
    expect(registries.workspaces.get(missingWorkspace.workspaceId)?.archivedAt).toBeNull();
    expect(archived).toEqual([]);

    projectReachable = true;
    const recovered = await service.runOnce();
    expect(recovered.changesApplied).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "workspace_archived",
          workspaceId: missingWorkspace.workspaceId,
          directory: missingCwd,
          reason: "directory_missing",
        }),
      ]),
    );
    expect(registries.workspaces.get(missingWorkspace.workspaceId)?.archivedAt).toBeTypeOf(
      "string",
    );
    expect(archived).toEqual([missingWorkspace.workspaceId]);
    service.dispose();
  });

  test("archives a missing owned managed workspace but preserves an unrelated projectless path", async () => {
    const paseoHome = "/memory/paseo";
    const managedCwd = `${paseoHome}/workspaces/wks_0123456789abcdef`;
    const unrelatedCwd = "/memory/unrelated/missing";
    const managed = makeWorkspace({
      workspaceId: "workspace-managed",
      projectId: null,
      cwd: managedCwd,
      isPaseoOwnedDirectory: true,
    });
    const unrelated = makeWorkspace({
      workspaceId: "workspace-unrelated",
      projectId: null,
      cwd: unrelatedCwd,
    });
    registries.workspaces.set(managed.workspaceId, managed);
    registries.workspaces.set(unrelated.workspaceId, unrelated);
    const archived: string[] = [];
    const service = new WorkspaceReconciliationService({
      paseoHome,
      projectRegistry: registries.projectRegistry,
      workspaceRegistry: registries.workspaceRegistry,
      logger: silentLogger,
      inspectDirectory: async (target) => (target === paseoHome ? "directory" : "missing"),
      onWorkspaceArchived: (workspaceId) => {
        archived.push(workspaceId);
      },
    });

    const result = await service.runOnce();

    expect(result.changesApplied).toEqual([
      {
        kind: "workspace_archived",
        workspaceId: managed.workspaceId,
        directory: managedCwd,
        reason: "directory_missing",
      },
    ]);
    expect(registries.workspaces.get(managed.workspaceId)?.archivedAt).toBeTypeOf("string");
    expect(registries.workspaces.get(unrelated.workspaceId)?.archivedAt).toBeNull();
    expect(archived).toEqual([managed.workspaceId]);
    service.dispose();
  });

  test("keeps a failed Git read active and applies metadata after the next successful pass", async () => {
    const projectRoot = "/memory/retry/project";
    const workspaceCwd = "/memory/retry/project/workspace";
    const currentProject = makeProject({ projectId: "project-retry", rootPath: projectRoot });
    const currentWorkspace = makeWorkspace({
      workspaceId: "workspace-retry",
      projectId: currentProject.projectId,
      cwd: workspaceCwd,
    });
    registries.projects.set(currentProject.projectId, currentProject);
    registries.workspaces.set(currentWorkspace.workspaceId, currentWorkspace);
    const git = new MemoryCheckoutService();
    git.failures.add(projectRoot);
    git.failures.add(workspaceCwd);
    const service = new WorkspaceReconciliationService({
      projectRegistry: registries.projectRegistry,
      workspaceRegistry: registries.workspaceRegistry,
      workspaceGitService: git.service,
      logger: silentLogger,
      inspectDirectory: async () => "directory",
    });

    const failed = await service.runOnce();
    expect(failed.changesApplied).toEqual([]);
    expect(registries.projects.get(currentProject.projectId)).toEqual(currentProject);
    expect(registries.workspaces.get(currentWorkspace.workspaceId)).toEqual(currentWorkspace);

    git.failures.clear();
    git.values.set(
      projectRoot,
      gitCheckout(projectRoot, {
        currentBranch: "main",
        remoteUrl: "https://example.invalid/retry.git",
        worktreeRoot: projectRoot,
      }),
    );
    git.values.set(
      workspaceCwd,
      gitCheckout(workspaceCwd, {
        currentBranch: "retry-branch",
        remoteUrl: "https://example.invalid/retry.git",
        worktreeRoot: workspaceCwd,
      }),
    );

    const recovered = await service.runOnce();
    expect(recovered.changesApplied).toHaveLength(2);
    expect(registries.projects.get(currentProject.projectId)).toMatchObject({ kind: "git" });
    expect(registries.workspaces.get(currentWorkspace.workspaceId)).toMatchObject({
      kind: "local_checkout",
      branch: "retry-branch",
      archivedAt: null,
    });
    service.dispose();
  });

  test("starts one watcher set and releases watchers, timers, and mutation subscriptions on dispose", async () => {
    const projectRoot = "/memory/watch/project";
    const projectRecord = makeProject({ projectId: "project-watch", rootPath: projectRoot });
    const projectless = makeWorkspace({
      workspaceId: "workspace-watch",
      projectId: null,
      cwd: "/memory/watch/projectless",
    });
    registries.projects.set(projectRecord.projectId, projectRecord);
    registries.workspaces.set(projectless.workspaceId, projectless);
    const clock = new MemoryClock();
    const watched: Array<{ rootPath: string; closed: boolean }> = [];
    const projectUpdates: string[] = [];
    const watchProjectRoot: ProjectRootWatch = (rootPath) => {
      const entry = { rootPath, closed: false };
      watched.push(entry);
      return { close: () => (entry.closed = true) };
    };
    const service = new WorkspaceReconciliationService({
      projectRegistry: registries.projectRegistry,
      workspaceRegistry: registries.workspaceRegistry,
      logger: silentLogger,
      clock,
      watchProjectRoot,
      onProjectUpdate: (update) => {
        projectUpdates.push(
          update.kind === "upsert"
            ? `upsert:${update.project.projectId}`
            : `remove:${update.projectId}`,
        );
      },
      inspectDirectory: async () => "directory",
    });

    await service.start();
    await service.start();
    expect(watched.map((entry) => entry.rootPath).sort()).toEqual(
      [projectRoot, projectless.cwd].sort(),
    );
    expect(watched).toHaveLength(2);
    expect(clock.intervals).toHaveLength(1);
    expect(clock.intervals[0]?.timer.unrefCalled).toBe(true);

    const updatedProject = { ...projectRecord, displayName: "updated" };
    await registries.projectRegistry.upsert(updatedProject);
    expect(projectUpdates).toEqual([`upsert:${projectRecord.projectId}`]);

    service.dispose();
    expect(watched.every((entry) => entry.closed)).toBe(true);
    expect(clock.intervals[0]?.timer.cleared).toBe(true);
    await registries.projectRegistry.upsert({ ...updatedProject, displayName: "ignored" });
    expect(projectUpdates).toEqual([`upsert:${projectRecord.projectId}`]);
  });
});
