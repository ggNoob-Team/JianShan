import { createTempDirSync, removeTempDirSync } from "../test-utils/temp-dir.js";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";
import type {
  FileObserver,
  FileObserverCallback,
  FileObserverDiagnostics,
  FileObserverSubscription,
} from "./file-observer/index.js";
import { getPaseoWorktreesRoot } from "../utils/worktree.js";
import { resolveRepositoryDefaultBranch } from "../utils/worktree-base-ref.js";
import { WorkspaceGitServiceImpl } from "./workspace-git-service.js";

const temporaryDirectories: string[] = [];

const emptyDiagnostics: FileObserverDiagnostics = {
  activeObservationCount: 0,
  nativeHandleCount: 0,
  nativeTrackedFileCount: 0,
  pendingEventCount: 0,
  pendingReconciliationWorkCount: 0,
  pendingClassificationCount: 0,
  reconciliationInFlightCount: 0,
  reconciliationCount: 0,
  scopedReconciliationCount: 0,
  fullReconciliationCount: 0,
  reconciliationFailureCount: 0,
  observerFailureCount: 0,
  directoryLimitFailureCount: 0,
  nativeEventCount: 0,
  nativeChangeEventCount: 0,
  nativeRenameEventCount: 0,
  nativePathlessEventCount: 0,
  nativeClassificationCount: 0,
  nativeShallowScanCount: 0,
  lastReconciliationDurationMs: 0,
  maxReconciliationDurationMs: 0,
};

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function createRepository(): string {
  const root = createTempDirSync("paseo-workspace-git-lane-b70c-");
  temporaryDirectories.push(root);
  const repository = path.join(root, "repo");
  mkdirSync(repository);
  git(repository, ["init", "--initial-branch=main"]);
  writeFileSync(path.join(repository, "tracked.txt"), "base\n");
  git(repository, ["add", "tracked.txt"]);
  git(repository, [
    "-c",
    "user.name=Workspace Git Lane",
    "-c",
    "user.email=workspace-git-lane@example.invalid",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "-m",
    "base",
  ]);
  return repository;
}

interface WatchRecord {
  directory: string;
  callback: FileObserverCallback;
  unsubscribeCalls: number;
}

function createObserverHarness(): {
  observer: FileObserver;
  records: WatchRecord[];
  closeCalls: number[];
} {
  const records: WatchRecord[] = [];
  const closeCalls: number[] = [];
  const observer: FileObserver = {
    async subscribe(directory, callback): Promise<FileObserverSubscription> {
      const record: WatchRecord = { directory, callback, unsubscribeCalls: 0 };
      records.push(record);
      return {
        updateIgnore: async () => {},
        unsubscribe: async () => {
          record.unsubscribeCalls += 1;
        },
      };
    },
    getDiagnostics: () => emptyDiagnostics,
    close: async () => {
      closeCalls.push(1);
    },
  };
  return { observer, records, closeCalls };
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    removeTempDirSync(directory);
  }
});

describe("workspace git service lane B70c", () => {
  test("reports real branch state and uncommitted plus base diffs", async () => {
    const repository = createRepository();
    git(repository, ["switch", "-c", "feature/demo"]);
    writeFileSync(path.join(repository, "feature.txt"), "feature commit\n");
    git(repository, ["add", "feature.txt"]);
    git(repository, [
      "-c",
      "user.name=Workspace Git Lane",
      "-c",
      "user.email=workspace-git-lane@example.invalid",
      "-c",
      "commit.gpgSign=false",
      "commit",
      "-m",
      "feature",
    ]);
    writeFileSync(path.join(repository, "tracked.txt"), "working tree edit\n");
    writeFileSync(path.join(repository, "untracked.txt"), "untracked\n");

    const service = new WorkspaceGitServiceImpl({
      logger: pino({ level: "silent" }),
      paseoHome: path.join(repository, ".paseo-home"),
    });
    try {
      const snapshot = await service.getSnapshot(repository, {
        force: true,
        includeForge: false,
        reason: "lane-state",
      });
      expect(snapshot.git).toMatchObject({
        isGit: true,
        repoRoot: repository,
        currentBranch: "feature/demo",
        isDirty: true,
        hasRemote: false,
        remoteUrl: null,
      });
      expect(snapshot.git.diffStat).toEqual(
        expect.objectContaining({ additions: 3, deletions: 1 }),
      );

      const uncommitted = await service.getCheckoutDiff(repository, {
        mode: "uncommitted",
        includeStructured: true,
      });
      expect(uncommitted.diff).toContain("tracked.txt");
      expect(uncommitted.diff).toContain("untracked.txt");
      expect(uncommitted.structured).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: "tracked.txt", isNew: false }),
          expect.objectContaining({ path: "untracked.txt", isNew: true }),
        ]),
      );

      const base = await service.getCheckoutDiff(repository, {
        mode: "base",
        baseRef: "main",
        includeStructured: true,
      });
      expect(base.diff).toContain("feature.txt");
      expect(base.structured).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: "feature.txt", isNew: true })]),
      );
    } finally {
      await service.dispose();
    }
  });

  test("resolves local branches, suggestions, default branch, stashes, and Paseo worktrees", async () => {
    const repository = createRepository();
    git(repository, ["branch", "feature/demo"]);
    git(repository, ["branch", "side"]);
    const root = path.dirname(repository);
    const worktreesRoot = path.join(root, "worktrees");
    const projectWorktreesRoot = await getPaseoWorktreesRoot(repository, undefined, worktreesRoot);
    mkdirSync(projectWorktreesRoot, { recursive: true });
    const sideWorktree = path.join(projectWorktreesRoot, "side");
    git(repository, ["worktree", "add", sideWorktree, "side"]);
    writeFileSync(path.join(repository, "stash.txt"), "stash\n");
    git(repository, ["stash", "push", "-u", "-m", "paseo-auto-stash: feature/demo"]);

    const service = new WorkspaceGitServiceImpl({
      logger: pino({ level: "silent" }),
      paseoHome: path.join(root, "paseo-home"),
      worktreesRoot,
    });
    try {
      await expect(service.validateBranchRef(repository, " feature/demo ")).rejects.toThrow(
        "Invalid branch:  feature/demo ",
      );
      await expect(service.validateBranchRef(repository, "missing")).resolves.toEqual({
        kind: "not-found",
      });
      await expect(service.hasLocalBranch(repository, "side")).resolves.toBe(true);
      await expect(service.hasLocalBranch(repository, "missing")).resolves.toBe(false);
      await expect(resolveRepositoryDefaultBranch(repository)).resolves.toBe("main");
      await expect(
        service.suggestBranchesForCwd(repository, { query: "feature", limit: 1 }),
      ).resolves.toEqual([expect.objectContaining({ name: "feature/demo", hasLocal: true })]);
      await expect(service.listStashes(repository, { paseoOnly: true })).resolves.toEqual([
        expect.objectContaining({
          branch: "feature/demo",
          isPaseo: true,
        }),
      ]);

      const worktrees = await service.listWorktrees(repository);
      expect(worktrees.map((worktree) => worktree.path)).toEqual([sideWorktree]);
    } finally {
      await service.dispose();
      git(repository, ["worktree", "remove", "--force", sideWorktree]);
    }
  });

  test("recovers a cached non-git checkout after the directory becomes a repository", async () => {
    const root = createTempDirSync("paseo-workspace-git-recovery-lane-b70c-");
    temporaryDirectories.push(root);
    const service = new WorkspaceGitServiceImpl({
      logger: pino({ level: "silent" }),
      paseoHome: path.join(root, "paseo-home"),
    });
    try {
      await expect(service.getSnapshot(root, { includeForge: false })).resolves.toMatchObject({
        git: { isGit: false },
      });
      git(root, ["init", "--initial-branch=main"]);
      writeFileSync(path.join(root, "recovered.txt"), "recovered\n");
      git(root, ["add", "recovered.txt"]);
      git(root, [
        "-c",
        "user.name=Workspace Git Lane",
        "-c",
        "user.email=workspace-git-lane@example.invalid",
        "-c",
        "commit.gpgSign=false",
        "commit",
        "-m",
        "recovered",
      ]);

      await expect(service.getCheckout(root)).resolves.toMatchObject({
        cwd: root,
        isGit: true,
        currentBranch: "main",
        worktreeRoot: root,
      });
      await expect(service.getSnapshot(root, { includeForge: false })).resolves.toMatchObject({
        git: { isGit: true, currentBranch: "main" },
      });
    } finally {
      await service.dispose();
    }
  });

  test("releases a working-tree observer and its workspace state", async () => {
    const repository = createRepository();
    const harness = createObserverHarness();
    const service = new WorkspaceGitServiceImpl({
      logger: pino({ level: "silent" }),
      paseoHome: path.join(repository, ".paseo-home"),
      fileObserver: harness.observer,
    });
    const onChange = () => {};

    const watch = await service.requestWorkingTreeWatch(repository, onChange);
    expect(watch.repoRoot).toBe(repository);
    expect(harness.records).toHaveLength(1);
    expect(service.getMetrics()).toMatchObject({
      workingTreeWatchTargetCount: 1,
      workingTreeWatchListenerCount: 1,
    });

    watch.unsubscribe();
    expect(harness.records[0]?.unsubscribeCalls).toBe(1);
    expect(service.getMetrics()).toMatchObject({
      workingTreeWatchTargetCount: 0,
      workingTreeWatchListenerCount: 0,
    });

    await service.dispose();
    expect(harness.closeCalls).toHaveLength(1);
  });
});
