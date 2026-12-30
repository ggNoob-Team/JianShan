import pino from "pino";
import { expect, test } from "vitest";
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
const logger = pino({ level: "silent" });

function notGitCheckout(cwd: string): ProjectCheckoutLitePayload {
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
  branch: string,
  root: string,
  remoteUrl = "https://example.invalid/repository.git",
): ProjectCheckoutLitePayload {
  return {
    cwd,
    isGit: true,
    currentBranch: branch,
    remoteUrl,
    worktreeRoot: root,
    isPaseoOwnedWorktree: false,
    mainRepoRoot: null,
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
        (record) => !record.archivedAt && record.rootPath === input.rootPath,
      );
      if (current) return current;
      const created = createPersistedProjectRecord({
        projectId: `project-${this.projects.size + 1}`,
        rootPath: input.rootPath,
        kind: input.kind,
        displayName: input.displayName,
        projectKey: input.projectKey ?? null,
        createdAt: input.timestamp,
        updatedAt: input.timestamp,
      });
      this.projects.set(created.projectId, created);
      await this.emitProject({ kind: "upsert", projectId: created.projectId, project: created });
      return created;
    },
    upsert: async (record) => {
      this.projects.set(record.projectId, record);
      await this.emitProject({ kind: "upsert", projectId: record.projectId, project: record });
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
    listActive: async () => [...this.workspaces.values()].filter((record) => !record.archivedAt),
    get: async (workspaceId) => this.workspaces.get(workspaceId) ?? null,
    update: async (workspaceId, updater) => {
      const current = this.workspaces.get(workspaceId);
      if (!current) return null;
      const updated = updater(current);
      this.workspaces.set(workspaceId, updated);
      await this.emitWorkspace({ kind: "upsert", workspaceId, workspace: updated });
      return updated;
    },
    upsert: async (record) => {
      this.workspaces.set(record.workspaceId, record);
      await this.emitWorkspace({
        kind: "upsert",
        workspaceId: record.workspaceId,
        workspace: record,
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

class MemoryGit {
  readonly reads: string[] = [];
  readonly values = new Map<string, ProjectCheckoutLitePayload>();
  readonly failures = new Set<string>();
  readonly service = {
    getCheckout: async (cwd: string): Promise<ProjectCheckoutLitePayload> => {
      this.reads.push(cwd);
      if (this.failures.has(cwd)) throw new Error(`checkout unavailable: ${cwd}`);
      return this.values.get(cwd) ?? notGitCheckout(cwd);
    },
  };
}

class MemoryTimer implements ReconciliationTimer {
  cleared = false;
  unrefCalled = false;

  unref(): void {
    this.unrefCalled = true;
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
    if (timer instanceof MemoryTimer) timer.cleared = true;
  }

  setInterval(callback: () => void | Promise<void>): ReconciliationTimer {
    const timer = new MemoryTimer();
    this.intervals.push({ callback, timer });
    return timer;
  }

  clearInterval(timer: ReconciliationTimer): void {
    if (timer instanceof MemoryTimer) timer.cleared = true;
  }

  async fireTimeout(): Promise<void> {
    const entry = this.timeouts.at(-1);
    if (!entry) throw new Error("No timeout scheduled");
    await entry.callback();
  }
}

class MemoryWatcher {
  closed = false;
  constructor(
    readonly rootPath: string,
    readonly onChange: (event: string, filename: string | Buffer | null) => void,
    readonly onError: (error: Error) => void,
  ) {}

  close(): void {
    this.closed = true;
  }
}

function makeProject(projectId: string, rootPath: string): PersistedProjectRecord {
  return createPersistedProjectRecord({
    projectId,
    rootPath,
    kind: "non_git",
    displayName: projectId,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
}

function makeWorkspace(
  workspaceId: string,
  projectId: string | null,
  cwd: string,
  kind: "directory" | "local_checkout" = "directory",
): PersistedWorkspaceRecord {
  return createPersistedWorkspaceRecord({
    workspaceId,
    projectId,
    cwd,
    kind,
    displayName: workspaceId,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
}

test("reconciles project, sibling, and projectless checkout metadata from memory", async () => {
  const registries = new MemoryRegistries();
  const git = new MemoryGit();
  const projectRoot = "/memory/reconcile/project";
  const siblingCwd = `${projectRoot}/sibling`;
  const unownedCwd = "/memory/reconcile/unowned";
  const project = makeProject("project-memory", projectRoot);
  const sibling = makeWorkspace("workspace-sibling", project.projectId, siblingCwd);
  const unowned = makeWorkspace("workspace-unowned", null, unownedCwd);
  registries.projects.set(project.projectId, project);
  registries.workspaces.set(sibling.workspaceId, sibling);
  registries.workspaces.set(unowned.workspaceId, unowned);
  git.values.set(projectRoot, gitCheckout(projectRoot, "main", projectRoot));
  git.values.set(siblingCwd, gitCheckout(siblingCwd, "feature/sibling", siblingCwd));
  git.values.set(unownedCwd, gitCheckout(unownedCwd, "feature/unowned", unownedCwd));
  const changes: unknown[] = [];
  const service = new WorkspaceReconciliationService({
    serverId: "memory-host",
    projectRegistry: registries.projectRegistry,
    workspaceRegistry: registries.workspaceRegistry,
    workspaceGitService: git.service,
    logger,
    inspectDirectory: async () => "directory",
    onChanges: (next) => changes.push(next),
  });

  const result = await service.reconcileGitMetadata();

  expect(result.changesApplied).toHaveLength(3);
  expect(result.changesApplied).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "project_updated", projectId: project.projectId }),
      expect.objectContaining({
        kind: "workspace_updated",
        workspaceId: sibling.workspaceId,
        fields: { kind: "local_checkout", branch: "feature/sibling", worktreeRoot: siblingCwd },
      }),
      expect.objectContaining({
        kind: "workspace_updated",
        workspaceId: unowned.workspaceId,
        fields: { kind: "local_checkout", branch: "feature/unowned", worktreeRoot: unownedCwd },
      }),
    ]),
  );
  expect(registries.projects.get(project.projectId)).toMatchObject({
    kind: "git",
    projectKey: deriveProjectKey({
      rootPath: projectRoot,
      remoteUrl: "https://example.invalid/repository.git",
      worktreeRoot: projectRoot,
      mainRepoRoot: null,
      serverId: "memory-host",
    }),
  });
  expect(registries.workspaces.get(sibling.workspaceId)).toMatchObject({
    kind: "local_checkout",
    branch: "feature/sibling",
  });
  expect(registries.workspaces.get(unowned.workspaceId)).toMatchObject({
    kind: "local_checkout",
    branch: "feature/unowned",
  });
  expect(changes).toEqual([result.changesApplied]);
  service.dispose();
});

test("uses the no-Git fallback to reconcile a stale Git record without external dependencies", async () => {
  const registries = new MemoryRegistries();
  const projectRoot = "/memory/no-git/project";
  const workspaceCwd = `${projectRoot}/workspace`;
  const project = { ...makeProject("project-no-git", projectRoot), kind: "git" as const };
  const workspace = makeWorkspace(
    "workspace-no-git",
    project.projectId,
    workspaceCwd,
    "local_checkout",
  );
  registries.projects.set(project.projectId, project);
  registries.workspaces.set(workspace.workspaceId, workspace);
  const service = new WorkspaceReconciliationService({
    projectRegistry: registries.projectRegistry,
    workspaceRegistry: registries.workspaceRegistry,
    logger,
    inspectDirectory: async () => "directory",
  });

  const result = await service.reconcileGitMetadata();

  expect(result.changesApplied).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "project_updated", projectId: project.projectId }),
      expect.objectContaining({ kind: "workspace_updated", workspaceId: workspace.workspaceId }),
    ]),
  );
  expect(registries.projects.get(project.projectId)).toMatchObject({ kind: "non_git" });
  expect(registries.workspaces.get(workspace.workspaceId)).toMatchObject({
    kind: "directory",
    branch: null,
    worktreeRoot: null,
  });
  service.dispose();
});

test("publishes changed project workspaces after a watched Git update and retries a failed pass", async () => {
  const registries = new MemoryRegistries();
  const git = new MemoryGit();
  const projectRoot = "/memory/watch/project";
  const workspaceCwd = `${projectRoot}/workspace`;
  const project = makeProject("project-watch", projectRoot);
  const workspace = makeWorkspace("workspace-watch", project.projectId, workspaceCwd);
  registries.projects.set(project.projectId, project);
  registries.workspaces.set(workspace.workspaceId, workspace);
  git.values.set(projectRoot, gitCheckout(projectRoot, "main", projectRoot));
  git.values.set(workspaceCwd, gitCheckout(workspaceCwd, "feature/watch", workspaceCwd));
  const clock = new MemoryClock();
  const watchers: MemoryWatcher[] = [];
  const published: string[][] = [];
  const watchProjectRoot: ProjectRootWatch = (rootPath, _options, onChange, onError) => {
    const watcher = new MemoryWatcher(rootPath, onChange, onError);
    watchers.push(watcher);
    return watcher;
  };
  const service = new WorkspaceReconciliationService({
    projectRegistry: registries.projectRegistry,
    workspaceRegistry: registries.workspaceRegistry,
    workspaceGitService: git.service,
    logger,
    clock,
    watchProjectRoot,
    inspectDirectory: async () => "directory",
    onWorkspacesChanged: async (ids) => {
      published.push(ids);
    },
  });

  await service.start();
  expect(watchers.map((watcher) => watcher.rootPath).sort()).toEqual([projectRoot].sort());
  watchers[0]!.onChange("change", ".git");
  await clock.fireTimeout();
  expect(published).toEqual([[workspace.workspaceId]]);

  git.failures.add(projectRoot);
  watchers[0]!.onChange("change", ".git");
  await clock.fireTimeout();
  expect(published).toEqual([[workspace.workspaceId]]);

  git.failures.delete(projectRoot);
  git.values.set(workspaceCwd, gitCheckout(workspaceCwd, "feature/recovered", workspaceCwd));
  watchers[0]!.onChange("change", ".git");
  await clock.fireTimeout();
  expect(published).toEqual([[workspace.workspaceId], [workspace.workspaceId]]);
  service.dispose();
});

test("handles mutation callback removal and watcher errors without retaining released resources", async () => {
  const registries = new MemoryRegistries();
  const projectRoot = "/memory/lifecycle/project";
  const project = makeProject("project-lifecycle", projectRoot);
  const projectless = makeWorkspace("workspace-projectless", null, "/memory/lifecycle/standalone");
  registries.projects.set(project.projectId, project);
  registries.workspaces.set(projectless.workspaceId, projectless);
  const clock = new MemoryClock();
  const watchers: MemoryWatcher[] = [];
  const updates: string[] = [];
  const watchProjectRoot: ProjectRootWatch = (rootPath, _options, onChange, onError) => {
    const watcher = new MemoryWatcher(rootPath, onChange, onError);
    watchers.push(watcher);
    return watcher;
  };
  const service = new WorkspaceReconciliationService({
    projectRegistry: registries.projectRegistry,
    workspaceRegistry: registries.workspaceRegistry,
    logger,
    clock,
    watchProjectRoot,
    inspectDirectory: async () => "directory",
    onProjectUpdate: (update) => {
      updates.push(update.kind === "upsert" ? update.project.projectId : update.projectId);
    },
  });

  await service.start();
  await registries.projectRegistry.archive(project.projectId, timestamp);
  expect(updates).toEqual([project.projectId]);
  await registries.emitWorkspace({
    kind: "upsert",
    workspaceId: projectless.workspaceId,
    workspace: projectless,
  });
  expect(watchers).toHaveLength(2);
  watchers[0]!.onError(new Error("watch failed"));
  expect(watchers[0]!.closed).toBe(true);
  service.dispose();
  expect(clock.intervals[0]!.timer.cleared).toBe(true);
  expect(watchers.every((watcher) => watcher.closed)).toBe(true);
});

test("preserves reconciliation state through an inspection timeout and applies it after recovery", async () => {
  const registries = new MemoryRegistries();
  const projectRoot = "/memory/timeout/project";
  const workspaceCwd = `${projectRoot}/workspace`;
  const project = makeProject("project-timeout", projectRoot);
  const workspace = makeWorkspace("workspace-timeout", project.projectId, workspaceCwd);
  registries.projects.set(project.projectId, project);
  registries.workspaces.set(workspace.workspaceId, workspace);
  let releaseInspection!: () => void;
  let blocked = true;
  const inspectionGate = new Promise<void>((resolve) => {
    releaseInspection = resolve;
  });
  const service = new WorkspaceReconciliationService({
    projectRegistry: registries.projectRegistry,
    workspaceRegistry: registries.workspaceRegistry,
    logger,
    inspectionTimeoutMs: 5,
    inspectDirectory: async (target) => {
      if (blocked && (target === projectRoot || target === workspaceCwd)) await inspectionGate;
      return target === projectRoot ? "directory" : "missing";
    },
  });

  const timedOut = await service.runOnce();
  expect(timedOut.changesApplied).toEqual([]);
  expect(registries.workspaces.get(workspace.workspaceId)?.archivedAt).toBeNull();

  blocked = false;
  releaseInspection();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const recovered = await service.runOnce();
  expect(recovered.changesApplied).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "workspace_archived",
        workspaceId: workspace.workspaceId,
        reason: "directory_missing",
      }),
    ]),
  );
  expect(registries.workspaces.get(workspace.workspaceId)?.archivedAt).toBeTypeOf("string");
  service.dispose();
});
