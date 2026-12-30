import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createGitHubService } from "../services/github-service.js";
import {
  getCheckoutRefDerivedState,
  getCheckoutSnapshotFacts,
  getCheckoutWorktreeState,
  readCheckoutCoverageState,
  type getPullRequestStatus as GetPullRequestStatus,
  type PullRequestStatusResult,
} from "../utils/checkout-git.js";
import { createTempDirSync, removeTempDirSync } from "../test-utils/temp-dir.js";
import { createIsolatedGitEnv, isolateTestGitEnv } from "../utils/git-test-env.js";
import { FileObservationLimitError } from "./file-observer/index.js";
import type {
  FileChange,
  FileObserver,
  FileObserverCallback,
  FileObserverDiagnostics,
  FileObserverOptions,
  FileObserverSubscription,
} from "./file-observer/index.js";
import {
  WorkspaceGitServiceImpl,
  type WorkspaceGitRuntimeSnapshot,
} from "./workspace-git-service.js";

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

interface WatchRecord {
  directory: string;
  callback: FileObserverCallback;
  unsubscribeCalls: number;
  precision: FileObserverOptions["precision"];
  ignore: string[];
  updates: string[][];
  rejectUpdate: boolean;
}

function createObserver(): { observer: FileObserver; records: WatchRecord[] } {
  const records: WatchRecord[] = [];
  const observer: FileObserver = {
    async subscribe(directory, callback, options): Promise<FileObserverSubscription> {
      const record: WatchRecord = {
        directory,
        callback,
        unsubscribeCalls: 0,
        precision: options?.precision,
        ignore: options?.ignore ?? [],
        updates: [],
        rejectUpdate: false,
      };
      records.push(record);
      return {
        updateIgnore: async (paths) => {
          record.updates.push(paths);
          if (record.rejectUpdate) throw new Error("watch backend lost its inventory");
        },
        unsubscribe: async () => {
          record.unsubscribeCalls += 1;
        },
      };
    },
    getDiagnostics: () => emptyDiagnostics,
    close: async () => {},
  };
  return { observer, records };
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    env: createIsolatedGitEnv(),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function createRepository(): string {
  const root = createTempDirSync("paseo-workspace-git-upstream-b70-");
  roots.push(root);
  git(root, ["init", "-b", "main"]);
  git(root, ["config", "user.name", "upstream-b70"]);
  git(root, ["config", "user.email", "upstream-b70@example.invalid"]);
  writeFileSync(path.join(root, "tracked.txt"), "base\n");
  git(root, ["add", "tracked.txt"]);
  git(root, ["-c", "commit.gpgsign=false", "commit", "-m", "base"]);
  return root;
}

beforeEach(() => isolateTestGitEnv());

afterEach(() => {
  vi.useRealTimers();
  for (const root of roots.splice(0)) removeTempDirSync(root);
});

describe("WorkspaceGitService upstream B70", () => {
  test("shares one working-tree subscription across listeners and releases after the last unsubscribe", async () => {
    const cwd = createRepository();
    const harness = createObserver();
    const service = new WorkspaceGitServiceImpl({
      logger: pino({ level: "silent" }),
      paseoHome: path.join(cwd, ".paseo-home"),
      fileObserver: harness.observer,
    });

    const first = await service.requestWorkingTreeWatch(cwd, () => {});
    const second = await service.requestWorkingTreeWatch(cwd, () => {});
    expect(harness.records.map((record) => record.directory)).toEqual([cwd]);
    expect(service.getMetrics()).toMatchObject({
      workingTreeWatchTargetCount: 1,
      workingTreeWatchListenerCount: 2,
    });

    first.unsubscribe();
    expect(harness.records[0]?.unsubscribeCalls).toBe(0);
    expect(service.getMetrics().workingTreeWatchListenerCount).toBe(1);

    second.unsubscribe();
    expect(harness.records[0]?.unsubscribeCalls).toBe(1);
    expect(service.getMetrics()).toMatchObject({
      workingTreeWatchTargetCount: 0,
      workingTreeWatchListenerCount: 0,
    });
    await service.dispose();
  });

  test("invalidates a cached diff from a watcher event and recovers after a failed diff read", async () => {
    const cwd = createRepository();
    const harness = createObserver();
    let diffText = "first diff";
    let reads = 0;
    const getCheckoutDiff = vi.fn(async () => {
      reads += 1;
      if (reads === 3) throw new Error("diff read failed");
      return { diff: diffText };
    });
    const service = new WorkspaceGitServiceImpl({
      logger: pino({ level: "silent" }),
      paseoHome: path.join(cwd, ".paseo-home"),
      fileObserver: harness.observer,
      deps: { getCheckoutDiff },
    });

    try {
      await expect(service.getCheckoutDiff(cwd, { mode: "uncommitted" })).resolves.toEqual({
        diff: "first diff",
      });
      diffText = "second diff";
      await expect(service.getCheckoutDiff(cwd, { mode: "uncommitted" })).resolves.toEqual({
        diff: "first diff",
      });

      const watch = await service.requestWorkingTreeWatch(cwd, () => {});
      const record = harness.records[0];
      if (!record) throw new Error("working-tree watcher was not registered");
      const event: FileChange = { path: path.join(cwd, "tracked.txt"), type: "update" };
      record.callback(null, [event]);
      await watch.unsubscribe();
      await expect(service.getCheckoutDiff(cwd, { mode: "uncommitted" })).resolves.toEqual({
        diff: "second diff",
      });

      await expect(service.getCheckoutDiff(cwd, { mode: "base", baseRef: "main" })).rejects.toThrow(
        "diff read failed",
      );
      diffText = "recovered diff";
      await expect(
        service.getCheckoutDiff(cwd, { mode: "base", baseRef: "main" }),
      ).resolves.toEqual({ diff: "recovered diff" });
      expect(getCheckoutDiff).toHaveBeenCalledTimes(4);
    } finally {
      await service.dispose();
    }
  });

  test("keeps Forge errors visible, then hydrates the same snapshot after the injected adapter recovers", async () => {
    const cwd = createRepository();
    git(cwd, ["remote", "add", "origin", "https://github.com/offline/repo.git"]);
    const getPullRequestStatus = vi.fn<typeof GetPullRequestStatus>();
    getPullRequestStatus.mockRejectedValueOnce(new Error("offline forge failure"));
    const pullRequest: NonNullable<PullRequestStatusResult["status"]> = {
      url: "https://github.com/offline/repo/pull/7",
      title: "Recovered change request",
      state: "open",
      baseRefName: "main",
      headRefName: "main",
      isMerged: false,
      checksStatus: "success",
      checks: [],
    };
    getPullRequestStatus.mockResolvedValue({
      status: pullRequest,
      authState: "authenticated",
      githubFeaturesEnabled: true,
    });
    const service = new WorkspaceGitServiceImpl({
      logger: pino({ level: "silent" }),
      paseoHome: path.join(cwd, ".paseo-home"),
      deps: {
        getPullRequestStatus,
        forgeOverrides: {
          github: {
            ...createGitHubService(),
            isAuthenticated: async () => true,
            getReferenceRepository: async () => null,
          },
        },
      },
    });

    try {
      const failed = await service.getSnapshot(cwd, {
        force: true,
        includeForge: true,
        reason: "initial-forge",
      });
      expect(failed.forge).toMatchObject({
        authState: "authenticated",
        pullRequest: null,
        error: { message: "offline forge failure" },
      });
      const recovered = await service.getSnapshot(cwd, {
        force: true,
        includeForge: true,
        reason: "retry-forge",
      });
      expect(recovered.forge).toMatchObject({
        authState: "authenticated",
        error: null,
        pullRequest: {
          url: pullRequest.url,
          title: pullRequest.title,
          isMerged: false,
        },
      });
      expect(getPullRequestStatus).toHaveBeenCalledTimes(2);
    } finally {
      await service.dispose();
    }
  });
});

type LocalDependencies = NonNullable<
  ConstructorParameters<typeof WorkspaceGitServiceImpl>[0]["deps"]
>;

function localObservation(cwd: string, deps: LocalDependencies = {}) {
  const { observer, records } = createObserver();
  const covered = new Map<string, number>();
  const service = new WorkspaceGitServiceImpl({
    logger: pino({ level: "silent" }),
    paseoHome: path.join(cwd, ".paseo-home"),
    fileObserver: observer,
    releaseGraceMs: 10_000,
    deps: {
      async readCheckoutCoverageState(directory, context) {
        const result = await readCheckoutCoverageState(directory, context);
        covered.set(directory, (covered.get(directory) ?? 0) + 1);
        return result;
      },
      createWatcherLivenessCanary: (directory) => ({
        path: path.join(directory, "canary"),
        filterEvents: (events) => events,
        verify: async () => {},
      }),
      runGitFetch: async () => ({ changes: [], error: null }),
      ...deps,
    },
  });
  function watch(directory: string) {
    const record = records.findLast(
      (entry) => entry.directory === directory && !entry.unsubscribeCalls,
    );
    if (!record) throw new Error(`Missing active subscription for ${directory}`);
    return record;
  }
  function register(directory: string) {
    const snapshots: WorkspaceGitRuntimeSnapshot[] = [];
    const previous = covered.get(directory) ?? 0;
    const subscription = service.registerWorkspace({ cwd: directory }, (snapshot) => {
      snapshots.push(snapshot);
    });
    // The initial coverage probe runs after setup; edits must not race its Git status read.
    async function waitForCoverage() {
      await vi.waitFor(
        () => {
          expect(covered.get(directory)).toBe(previous + 1);
        },
        { timeout: 4000, interval: 10 },
      );
    }
    return { snapshots, waitForCoverage, unsubscribe: subscription.unsubscribe };
  }
  return { service, records, watch, register };
}

function linkedCheckout(cwd: string) {
  const parent = createTempDirSync("paseo-b70-linked-");
  const linked = path.join(parent, "draft");
  git(cwd, ["worktree", "add", "-b", "draft", linked, "main"]);
  return linked;
}

function changed(record: WatchRecord, ...paths: string[]) {
  record.callback(
    null,
    paths.map((file) => ({ path: path.resolve(record.directory, file), type: "update" })),
  );
}

async function ready(service: WorkspaceGitServiceImpl, count: number) {
  await vi.waitFor(
    () => {
      expect(service.getMetrics()).toMatchObject({
        workspaceObservationSetupInFlightCount: 0,
        workspaceRefreshInFlightCount: 0,
        repositoryTargetCount: 1,
        repositoryWorkspaceLinkCount: count,
        workingTreeWatchTargetCount: count,
        fetchInFlightCount: 0,
      });
    },
    { timeout: 4000, interval: 10 },
  );
}

function useObservationClock() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
}

test("shares a checkout watch across nested directories but keeps linked worktree diff caches separate", async () => {
  const cwd = createRepository();
  const linked = linkedCheckout(cwd);
  const nested = path.join(cwd, "src");
  mkdirSync(nested);
  const { service, records, watch } = localObservation(cwd);
  const rootChanged = vi.fn<() => void>();
  const nestedChanged = vi.fn<() => void>();
  const linkedChanged = vi.fn<() => void>();
  try {
    const [root, child, sibling] = await Promise.all([
      service.requestWorkingTreeWatch(cwd, rootChanged),
      service.requestWorkingTreeWatch(nested, nestedChanged),
      service.requestWorkingTreeWatch(linked, linkedChanged),
    ]);
    expect([root.repoRoot, child.repoRoot, sibling.repoRoot]).toEqual([cwd, cwd, linked]);
    expect(records.map((record) => record.directory).sort()).toEqual([cwd, linked].sort());
    expect(service.getMetrics()).toMatchObject({
      workingTreeWatchTargetCount: 2,
      workingTreeWatchListenerCount: 3,
    });
    const rootWatch = watch(cwd);
    const linkedWatch = watch(linked);
    const previous = await service.getCheckoutDiff(cwd, { mode: "uncommitted" });
    const siblingDiff = await service.getCheckoutDiff(linked, { mode: "uncommitted" });
    expect(previous.diff).toBe("");
    expect(siblingDiff.diff).toBe("");
    writeFileSync(path.join(cwd, "tracked.txt"), "root edit\n");
    writeFileSync(path.join(linked, "tracked.txt"), "linked edit\n");
    changed(rootWatch, ".git/index", ".git/HEAD");
    expect(rootChanged).not.toHaveBeenCalled();
    await expect(service.getCheckoutDiff(cwd, { mode: "uncommitted" })).resolves.toBe(previous);
    changed(rootWatch, "tracked.txt", "tracked.txt");
    expect(rootChanged).toHaveBeenCalledTimes(1);
    expect(nestedChanged).toHaveBeenCalledTimes(1);
    expect(linkedChanged).not.toHaveBeenCalled();
    const edited = await service.getCheckoutDiff(cwd, { mode: "uncommitted" });
    expect(edited.diff).toContain("+root edit");
    await expect(service.getCheckoutDiff(linked, { mode: "uncommitted" })).resolves.toBe(
      siblingDiff,
    );
    root.unsubscribe();
    changed(linkedWatch, "tracked.txt");
    expect(linkedChanged).toHaveBeenCalledTimes(1);
    expect((await service.getCheckoutDiff(linked, { mode: "uncommitted" })).diff).toContain(
      "+linked edit",
    );
    await expect(service.getCheckoutDiff(cwd, { mode: "uncommitted" })).resolves.toBe(edited);
    changed(rootWatch, "tracked.txt");
    expect(rootChanged).toHaveBeenCalledTimes(1);
    expect(nestedChanged).toHaveBeenCalledTimes(2);
    child.unsubscribe();
    expect(rootWatch.unsubscribeCalls).toBe(1);
    expect(linkedWatch.unsubscribeCalls).toBe(0);
    sibling.unsubscribe();
    expect(linkedWatch.unsubscribeCalls).toBe(1);
  } finally {
    await service.dispose();
  }
});

test("routes a private HEAD and a shared branch ref to their checkout while a sibling drops to Forge-only and rejoins", async () => {
  const cwd = createRepository();
  const linked = linkedCheckout(cwd);
  const common = path.join(cwd, ".git");
  const privateGit = git(linked, ["rev-parse", "--absolute-git-dir"]).trim();
  useObservationClock();
  const { service, watch, register, records } = localObservation(cwd);
  try {
    const main = register(cwd);
    const draft = register(linked);
    await Promise.all([main.waitForCoverage(), draft.waitForCoverage()]);
    await ready(service, 2);
    const shared = watch(common);
    const originalMain = watch(cwd);
    expect(records).toHaveLength(3);
    expect(main.snapshots.map((s) => s.git.currentBranch)).toEqual(["main"]);
    expect(draft.snapshots.map((s) => s.git.currentBranch)).toEqual(["draft"]);
    const mainDiff = await service.getCheckoutDiff(cwd, { mode: "uncommitted" });
    const draftBase = await service.getCheckoutDiff(linked, { mode: "base", baseRef: "main" });
    expect(draftBase.diff).toBe("");
    git(linked, ["switch", "-c", "review/one"]);
    changed(shared, path.join(privateGit, "HEAD"), path.join(privateGit, "index"));
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => {
      expect(draft.snapshots.at(-1)?.git.currentBranch).toBe("review/one");
    });
    expect(main.snapshots).toHaveLength(1);
    await expect(service.getCheckoutDiff(cwd, { mode: "uncommitted" })).resolves.toBe(mainDiff);
    const forgeUpdates: string[] = [];
    const light = service.observeForge({ cwd }, (snapshot) => {
      forgeUpdates.push(snapshot.git.currentBranch ?? "detached");
    });
    main.unsubscribe();
    expect(originalMain.unsubscribeCalls).toBe(1);
    expect(shared.unsubscribeCalls).toBe(0);
    expect(service.getMetrics()).toMatchObject({
      workspaceListenerCount: 1,
      forgeListenerCount: 1,
      repositoryWorkspaceLinkCount: 1,
      workingTreeWatchTargetCount: 1,
    });
    writeFileSync(path.join(linked, "tracked.txt"), "committed in linked checkout\n");
    git(linked, ["-c", "commit.gpgsign=false", "commit", "-am", "linked change"]);
    const newHead = git(linked, ["rev-parse", "HEAD"]).trim();
    changed(shared, "refs/heads/review/one");
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => {
      expect(draft.snapshots.at(-1)?.git).toMatchObject({
        currentBranch: "review/one",
        headSha: newHead,
        isDirty: false,
      });
    });
    const committed = await service.getCheckoutDiff(linked, { mode: "base", baseRef: "main" });
    expect(committed.diff).toContain("+committed in linked checkout");
    expect(forgeUpdates).toEqual([]);
    git(cwd, ["switch", "-c", "reconnected"]);
    const resumed = register(cwd);
    await resumed.waitForCoverage();
    await ready(service, 2);
    expect(resumed.snapshots.at(-1)?.git.currentBranch).toBe("reconnected");
    expect(forgeUpdates).toEqual(["reconnected"]);
    expect(watch(common)).toBe(shared);
    expect(records).toHaveLength(4);
    light.unsubscribe();
    resumed.unsubscribe();
    draft.unsubscribe();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(shared.unsubscribeCalls).toBe(1);
    expect(service.getMetrics()).toMatchObject({
      workspaceTargetCount: 0,
      repositoryTargetCount: 0,
      workingTreeWatchTargetCount: 0,
    });
  } finally {
    await service.dispose();
  }
});

test("reuses a warm subscription, retires it on an unattended edit and revalidates the retained snapshot once", async () => {
  const cwd = createRepository();
  useObservationClock();
  const facts = vi.fn(getCheckoutSnapshotFacts);
  const { service, watch, register, records } = localObservation(cwd, {
    getCheckoutSnapshotFacts: facts,
  });
  const invalidated: string[] = [];
  const published: boolean[] = [];
  try {
    service.onSnapshotInvalidated(() => {
      throw new Error("disconnected reader");
    });
    const invalidations = service.onSnapshotInvalidated((directory) => {
      invalidated.push(directory);
    });
    service.onSnapshotUpdated((snapshot) => {
      published.push(snapshot.git.isDirty === true);
    });
    const first = register(cwd);
    await first.waitForCoverage();
    await ready(service, 1);
    const tree = watch(cwd);
    first.unsubscribe();
    await vi.advanceTimersByTimeAsync(9_000);
    const second = register(cwd);
    service.markUnwatchedStateStale(cwd);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(invalidated).toEqual([]);
    expect(records).toHaveLength(2);
    expect(service.getMetrics().workspaceListenerCount).toBe(1);
    expect(watch(cwd)).toBe(tree);
    second.unsubscribe();
    writeFileSync(path.join(cwd, "tracked.txt"), "offline change\n");
    changed(tree, "tracked.txt");
    expect(tree.unsubscribeCalls).toBe(1);
    expect(service.getMetrics()).toMatchObject({
      workspaceTargetCount: 0,
      repositoryTargetCount: 0,
      workingTreeWatchTargetCount: 0,
    });
    expect(facts).toHaveBeenCalledTimes(1);
    const stale = await service.getGitSnapshot(cwd);
    expect(stale.git).toMatchObject({ currentBranch: "main", isDirty: false });
    await vi.waitFor(() => {
      expect(published).toEqual([false, true]);
    });
    expect(facts).toHaveBeenCalledTimes(2);
    const fresh = await service.getGitSnapshot(cwd);
    // The local default branch has no remote comparison ref, but its worktree diff is available.
    expect(fresh.git).toMatchObject({ currentBranch: "main", isDirty: true, diffStat: null });
    const diff = await service.getCheckoutDiff(cwd, { mode: "uncommitted" });
    expect(diff.diff).toContain("-base\n+offline change");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(service.getMetrics().workspaceTargetCount).toBe(0);
    git(cwd, ["restore", "tracked.txt"]);
    service.onWorkspaceStateMayHaveChanged(cwd);
    expect(invalidated).toEqual([cwd]);
    expect(facts).toHaveBeenCalledTimes(2);
    expect((await service.getGitSnapshot(cwd)).git.isDirty).toBe(false);
    expect(published).toEqual([false, true, false]);
    expect(facts).toHaveBeenCalledTimes(3);
    invalidations.unsubscribe();
    service.markUnwatchedStateStale(cwd);
    expect(invalidated).toEqual([cwd]);
  } finally {
    await service.dispose();
  }
});

test("deduplicates dirty bursts, retries a failed incremental read and merges a pending edit with HEAD movement", async () => {
  const cwd = createRepository();
  git(cwd, ["switch", "-c", "incremental"]);
  useObservationClock();
  const facts = vi.fn(getCheckoutSnapshotFacts);
  const worktree = vi.fn(getCheckoutWorktreeState);
  worktree.mockRejectedValueOnce(new Error("transient index read failure"));
  const { service, register, watch } = localObservation(cwd, {
    getCheckoutSnapshotFacts: facts,
    getCheckoutWorktreeState: worktree,
  });
  try {
    const active = register(cwd);
    await active.waitForCoverage();
    await ready(service, 1);
    const tree = watch(cwd);
    writeFileSync(path.join(cwd, "tracked.txt"), "first\nsecond\n");
    changed(tree, "tracked.txt");
    await vi.advanceTimersByTimeAsync(600);
    changed(tree, "tracked.txt");
    await vi.advanceTimersByTimeAsync(999);
    expect(worktree).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await ready(service, 1);
    expect(worktree).toHaveBeenCalledTimes(1);
    expect(active.snapshots.map((s) => s.git.isDirty)).toEqual([false]);
    changed(tree, "tracked.txt");
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => {
      expect(active.snapshots.at(-1)?.git).toMatchObject({
        isDirty: true,
        diffStat: { additions: 2, deletions: 1 },
      });
    });
    expect(worktree).toHaveBeenCalledTimes(2);
    expect(facts).toHaveBeenCalledTimes(1);
    git(cwd, ["switch", "-c", "combined"]);
    git(cwd, ["restore", "tracked.txt"]);
    changed(tree, "tracked.txt");
    changed(watch(path.join(cwd, ".git")), "HEAD", "index");
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => {
      expect(active.snapshots.at(-1)?.git).toMatchObject({
        currentBranch: "combined",
        isDirty: false,
      });
    });
    expect(facts).toHaveBeenCalledTimes(2);
    expect(worktree).toHaveBeenCalledTimes(2);
    expect(service.getMetrics().workspaceRefreshQueuedCount).toBe(0);
  } finally {
    await service.dispose();
  }
});

test("rebuilds changes-only observation after an ignore update fails and rejects events from retired handles", async () => {
  const cwd = createRepository();
  const output = path.join(cwd, "output");
  const gitDir = path.join(cwd, ".git");
  writeFileSync(path.join(cwd, ".gitignore"), "output/\n");
  useObservationClock();
  const { service, watch, records } = localObservation(cwd);
  const notify = vi.fn<() => void>();
  try {
    const subscription = await service.requestWorkingTreeWatch(cwd, notify);
    const exact = watch(cwd);
    expect(exact.precision).toBe("exact");
    exact.callback(new FileObservationLimitError(cwd, 8), []);
    await vi.waitFor(() => {
      expect(records).toHaveLength(2);
    });
    const limited = watch(cwd);
    expect(exact.unsubscribeCalls).toBe(1);
    expect(limited.precision).toBe("changes");
    expect(limited.ignore).toEqual([gitDir]);
    expect(notify).toHaveBeenCalledTimes(1);
    changed(exact, "tracked.txt");
    expect(notify).toHaveBeenCalledTimes(1);
    mkdirSync(output);
    writeFileSync(path.join(output, "bundle.js"), "generated\n");
    limited.rejectUpdate = true;
    changed(limited, cwd);
    await vi.advanceTimersByTimeAsync(300);
    await vi.waitFor(() => {
      expect(limited.updates).toEqual([[gitDir, output]]);
    });
    expect(notify).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.waitFor(() => {
      expect(records).toHaveLength(3);
    });
    const recovered = watch(cwd);
    expect(recovered.precision).toBe("changes");
    expect(recovered.ignore).toEqual([gitDir, output]);
    expect(service.getMetrics().watcherErrorCallbackCount).toBe(1);
    notify.mockClear();
    changed(limited, "tracked.txt");
    changed(recovered, "output/bundle.js", ".git/index");
    expect(notify).not.toHaveBeenCalled();
    writeFileSync(path.join(cwd, ".gitignore"), "");
    changed(recovered, ".gitignore");
    await vi.waitFor(() => {
      expect(recovered.updates).toEqual([[gitDir]]);
    });
    expect(notify).toHaveBeenCalledTimes(2);
    changed(recovered, "output/bundle.js");
    expect(notify).toHaveBeenCalledTimes(3);
    subscription.unsubscribe();
    expect(recovered.unsubscribeCalls).toBe(1);
    expect(service.getMetrics().workingTreeWatchTargetCount).toBe(0);
  } finally {
    await service.dispose();
  }
});

function latch() {
  let release: () => void = () => {
    throw new Error("Latch not initialized");
  };
  const promise = new Promise<void>((resolve) => {
    release = () => {
      resolve();
    };
  });
  return { release, promise };
}

test("marks an invalidated in-flight snapshot partial and folds two late demands into one fresh pass", async () => {
  const cwd = createRepository();
  const started = latch();
  const proceed = latch();
  const facts = vi.fn(getCheckoutSnapshotFacts);
  facts.mockImplementationOnce(async (...args) => {
    const captured = await getCheckoutSnapshotFacts(...args);
    started.release();
    await proceed.promise;
    return captured;
  });
  const { service } = localObservation(cwd, { getCheckoutSnapshotFacts: facts });
  const publications: { branch: string | null; refreshed: boolean }[] = [];
  const invalidated: string[] = [];
  try {
    service.onSnapshotUpdated(() => {
      throw new Error("store offline");
    });
    service.onSnapshotUpdated((snapshot, meta) => {
      publications.push({ branch: snapshot.git.currentBranch, refreshed: meta.refreshed });
    });
    service.onSnapshotInvalidated((directory) => {
      invalidated.push(directory);
    });
    const initial = service.getGitSnapshot(cwd, { force: true, reason: "initial-demand" });
    await started.promise;
    git(cwd, ["switch", "-c", "after-invalidation"]);
    service.markUnwatchedStateStale(cwd);
    const next = service.getGitSnapshot(cwd, {
      force: true,
      reason: "mutation",
      afterInFlight: true,
    });
    const full = service.getSnapshot(cwd, {
      force: true,
      reason: "reconnect",
      includeForge: true,
      afterInFlight: true,
    });
    expect(service.getMetrics()).toMatchObject({
      workspaceRefreshInFlightCount: 1,
      workspaceRefreshQueuedCount: 1,
    });
    expect(invalidated).toEqual([cwd]);
    proceed.release();
    const results = await Promise.all([initial, next, full]);
    expect(results.map((result) => result.git.currentBranch)).toEqual([
      "after-invalidation",
      "after-invalidation",
      "after-invalidation",
    ]);
    expect(publications).toEqual([
      { branch: "main", refreshed: false },
      { branch: "after-invalidation", refreshed: true },
    ]);
    expect(facts).toHaveBeenCalledTimes(2);
    expect(service.getMetrics()).toMatchObject({
      workspaceRefreshInFlightCount: 0,
      workspaceRefreshQueuedCount: 0,
    });
  } finally {
    proceed.release();
    await service.dispose();
  }
});

test("buffers remote tracking events mid-fetch, then uses narrow ref updates and falls back to real checkout facts on failure", async () => {
  const cwd = createRepository();
  const base = git(cwd, ["rev-parse", "HEAD"]).trim();
  git(cwd, ["remote", "add", "origin", path.join(cwd, ".git")]);
  const ref = "refs/remotes/origin/main";
  git(cwd, ["update-ref", ref, base]);
  git(cwd, ["branch", "--set-upstream-to=origin/main", "main"]);
  git(cwd, ["-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "ahead"]);
  const head = git(cwd, ["rev-parse", "HEAD"]).trim();
  const fetchStarted = latch();
  const publish = latch();
  useObservationClock();
  const derived = vi.fn(getCheckoutRefDerivedState);
  const facts = vi.fn(getCheckoutSnapshotFacts);
  const { service, register, watch } = localObservation(cwd, {
    getCheckoutRefDerivedState: derived,
    getCheckoutSnapshotFacts: facts,
    async runGitFetch(_directory, observer) {
      observer.onRefSnapshot("before");
      fetchStarted.release();
      await publish.promise;
      observer.onRefSnapshot("after");
      return {
        changes: [{ kind: "moved", ref: "origin/main", beforeOid: base, afterOid: head }],
        remoteRefs: new Set(["origin/main"]),
        allRefs: new Map([
          [ref, head],
          ["refs/heads/main", head],
        ]),
        error: null,
      };
    },
  });
  try {
    const active = register(cwd);
    await active.waitForCoverage();
    await fetchStarted.promise;
    await vi.waitFor(() => {
      expect(active.snapshots.at(-1)?.git).toMatchObject({
        upstreamState: "tracked",
        aheadOfOrigin: 1,
        behindOfOrigin: 0,
      });
    });
    const common = watch(path.join(cwd, ".git"));
    git(cwd, ["update-ref", ref, head]);
    changed(common, ref);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(service.getMetrics().fetchInFlightCount).toBe(1);
    expect(derived).not.toHaveBeenCalled();
    expect(facts).toHaveBeenCalledTimes(1);
    expect(active.snapshots.at(-1)?.git.aheadOfOrigin).toBe(1);
    publish.release();
    await ready(service, 1);
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => {
      expect(active.snapshots.at(-1)?.git).toMatchObject({
        headSha: head,
        aheadOfOrigin: 0,
        behindOfOrigin: 0,
      });
    });
    expect(derived).toHaveBeenCalledTimes(1);
    expect(derived.mock.calls[0]?.[3]).toEqual(new Set(["origin/main"]));
    expect(facts).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5_001);
    derived.mockRejectedValueOnce(new Error("reference changed while resolving"));
    git(cwd, ["update-ref", ref, base]);
    changed(common, "refs/remotes/origin", ref);
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => {
      expect(active.snapshots.at(-1)?.git).toMatchObject({
        headSha: head,
        aheadOfOrigin: 1,
        behindOfOrigin: 0,
        isDirty: false,
      });
    });
    expect(derived).toHaveBeenCalledTimes(2);
    expect(facts).toHaveBeenCalledTimes(2);
  } finally {
    publish.release();
    await service.dispose();
  }
});
