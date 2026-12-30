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
import { WorkspaceGitServiceImpl } from "./workspace-git-service.js";

const roots: string[] = [];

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

function repository(): string {
  const root = createTempDirSync("paseo-workspace-git-lane-u70g-");
  roots.push(root);
  mkdirSync(path.join(root, "repo"));
  const repo = path.join(root, "repo");
  git(repo, ["init", "--initial-branch=main"]);
  writeFileSync(path.join(repo, "tracked.txt"), "base\n");
  git(repo, ["add", "tracked.txt"]);
  git(repo, [
    "-c",
    "user.name=Workspace Git U70g",
    "-c",
    "user.email=workspace-git-u70g@example.invalid",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "-m",
    "base",
  ]);
  return repo;
}

interface WatchRecord {
  directory: string;
  callback: FileObserverCallback;
  unsubscribeCalls: number;
}

function observerHarness(): { observer: FileObserver; records: WatchRecord[] } {
  const records: WatchRecord[] = [];
  const observer: FileObserver = {
    async subscribe(directory, callback): Promise<FileObserverSubscription> {
      const record: WatchRecord = { directory, callback, unsubscribeCalls: 0 };
      records.push(record);
      return {
        updateIgnore: async () => undefined,
        unsubscribe: async () => {
          record.unsubscribeCalls += 1;
        },
      };
    },
    getDiagnostics: () => emptyDiagnostics,
    close: async () => undefined,
  };
  return { observer, records };
}

afterEach(() => {
  for (const root of roots.splice(0)) removeTempDirSync(root);
});

describe("WorkspaceGitServiceImpl lane U70g", () => {
  test("shares a working-tree watch and releases it only after the last listener leaves", async () => {
    const repo = repository();
    const harness = observerHarness();
    const service = new WorkspaceGitServiceImpl({
      logger: pino({ level: "silent" }),
      paseoHome: path.join(repo, ".paseo-home"),
      fileObserver: harness.observer,
    });

    const first = await service.requestWorkingTreeWatch(repo, () => undefined);
    const second = await service.requestWorkingTreeWatch(repo, () => undefined);
    expect(harness.records).toHaveLength(1);
    expect(service.getMetrics()).toMatchObject({
      workingTreeWatchTargetCount: 1,
      workingTreeWatchListenerCount: 2,
    });

    first.unsubscribe();
    expect(harness.records[0]?.unsubscribeCalls).toBe(0);
    expect(service.getMetrics()).toMatchObject({
      workingTreeWatchTargetCount: 1,
      workingTreeWatchListenerCount: 1,
    });

    second.unsubscribe();
    expect(harness.records[0]?.unsubscribeCalls).toBe(1);
    expect(service.getMetrics()).toMatchObject({
      workingTreeWatchTargetCount: 0,
      workingTreeWatchListenerCount: 0,
    });
    await service.dispose();
  });

  test("rejects repository-only operations for a non-git directory and rejects all reads after disposal", async () => {
    const root = createTempDirSync("paseo-workspace-git-nonrepo-u70g-");
    roots.push(root);
    const service = new WorkspaceGitServiceImpl({
      logger: pino({ level: "silent" }),
      paseoHome: path.join(root, ".paseo-home"),
    });

    await expect(service.getSnapshot(root, { includeForge: false })).resolves.toMatchObject({
      cwd: root,
      git: { isGit: false, repoRoot: null },
    });
    await expect(service.resolveRepoRoot(root)).rejects.toThrow(
      "Create worktree requires a git repository",
    );

    await service.dispose();
    await expect(service.getSnapshot(root, { includeForge: false })).rejects.toThrow(
      "WorkspaceGitService is disposed",
    );
  });
});
