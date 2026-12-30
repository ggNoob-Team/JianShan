import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";

import type { FileObserver, FileObserverDiagnostics } from "./file-observer/index.js";
import { WorkspaceGitServiceImpl } from "./workspace-git-service.js";

const CWD = "/offline/workspace-au";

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

function createMemoryFileObserver(): FileObserver {
  return {
    subscribe: async () => ({
      updateIgnore: async () => {},
      unsubscribe: async () => {},
    }),
    getDiagnostics: () => emptyDiagnostics,
    close: async () => {},
  };
}

function createService(options?: { getCheckoutSnapshotFacts?: () => Promise<{ isGit: false }> }) {
  let factsCalls = 0;
  const service = new WorkspaceGitServiceImpl({
    logger: pino({ level: "silent" }),
    paseoHome: "/offline/paseo-home",
    releaseGraceMs: 0,
    fileObserver: createMemoryFileObserver(),
    deps: {
      getCheckoutSnapshotFacts: async () => {
        factsCalls += 1;
        return options?.getCheckoutSnapshotFacts?.() ?? { isGit: false };
      },
      getCheckoutStatus: async () => ({ isGit: false }),
      workspaceFolderExists: async () => true,
      now: () => new Date("2026-12-29T00:00:00.000Z"),
      monotonicNow: () => 0,
    },
  });
  return {
    service,
    get factsCalls() {
      return factsCalls;
    },
  };
}

async function captureFailure(operation: Promise<unknown>): Promise<unknown> {
  try {
    await operation;
  } catch (error) {
    return error;
  }
  throw new Error("Expected the operation to fail");
}

function captureSynchronousFailure(operation: () => void): unknown {
  try {
    operation();
  } catch (error) {
    return error;
  }
  throw new Error("Expected the operation to fail");
}

function expectedNoGitSnapshot() {
  return {
    cwd: CWD,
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
  };
}

describe("WorkspaceGitServiceImpl upstream AU", () => {
  const services: WorkspaceGitServiceImpl[] = [];

  afterEach(async () => {
    await Promise.all(services.splice(0).map((service) => service.dispose()));
  });

  test("coalesces concurrent snapshot reads, then recovers after a failed refresh", async () => {
    let shouldFail = true;
    const harness = createService({
      getCheckoutSnapshotFacts: async () => {
        if (shouldFail) {
          shouldFail = false;
          throw new Error("temporary snapshot failure");
        }
        return { isGit: false };
      },
    });
    services.push(harness.service);

    const first = harness.service.getSnapshot(CWD, {
      force: true,
      includeForge: false,
      reason: "concurrent-first",
    });
    const second = harness.service.getSnapshot(CWD, {
      force: true,
      includeForge: false,
      reason: "concurrent-second",
    });

    const failures = await Promise.all([captureFailure(first), captureFailure(second)]);
    expect(failures).toEqual([
      new Error("temporary snapshot failure"),
      new Error("temporary snapshot failure"),
    ]);
    expect(harness.factsCalls).toBe(1);

    await expect(
      harness.service.getSnapshot(CWD, {
        force: true,
        includeForge: false,
        reason: "recovered-read",
      }),
    ).resolves.toEqual(expectedNoGitSnapshot());
    expect(harness.factsCalls).toBe(2);
  });

  test("publishes one snapshot to concurrent listeners and removes each subscription cleanly", async () => {
    const harness = createService();
    services.push(harness.service);
    const firstUpdates: string[] = [];
    const secondUpdates: string[] = [];
    const first = harness.service.onSnapshotUpdated((snapshot) => {
      firstUpdates.push(snapshot.cwd);
    });
    const second = harness.service.onSnapshotUpdated((snapshot) => {
      secondUpdates.push(snapshot.cwd);
    });

    await harness.service.getSnapshot(CWD, {
      force: true,
      includeForge: false,
      reason: "publish-first",
    });
    expect(firstUpdates).toEqual([CWD]);
    expect(secondUpdates).toEqual([CWD]);
    expect(harness.service.getMetrics().snapshotUpdatedListenerCount).toBe(2);

    first.unsubscribe();
    await harness.service.getSnapshot(CWD, {
      force: true,
      includeForge: false,
      reason: "publish-second",
    });
    expect(firstUpdates).toEqual([CWD]);
    expect(secondUpdates).toEqual([CWD, CWD]);

    second.unsubscribe();
    await harness.service.getSnapshot(CWD, {
      force: true,
      includeForge: false,
      reason: "publish-after-unsubscribe",
    });
    expect(firstUpdates).toEqual([CWD]);
    expect(secondUpdates).toEqual([CWD, CWD]);
    expect(harness.service.getMetrics().snapshotUpdatedListenerCount).toBe(0);
  });

  test("notifies invalidation subscribers once and forces a fresh snapshot after stale marking", async () => {
    const harness = createService();
    services.push(harness.service);
    const invalidated: string[] = [];
    const subscription = harness.service.onSnapshotInvalidated((cwd) => {
      invalidated.push(cwd);
    });

    await harness.service.getSnapshot(CWD, {
      force: true,
      includeForge: false,
      reason: "warm-snapshot",
    });
    expect(harness.factsCalls).toBe(1);

    harness.service.markUnwatchedStateStale(CWD);
    expect(invalidated).toEqual([CWD]);

    subscription.unsubscribe();
    harness.service.markUnwatchedStateStale(CWD);
    expect(invalidated).toEqual([CWD]);

    await expect(
      harness.service.getSnapshot(CWD, {
        force: true,
        includeForge: false,
        reason: "after-invalidation",
      }),
    ).resolves.toEqual(expectedNoGitSnapshot());
    expect(harness.factsCalls).toBe(2);
    expect(harness.service.getMetrics().snapshotUpdatedListenerCount).toBe(0);
  });

  test("does not retain global subscriptions after disposal and rejects later registration", async () => {
    const harness = createService();
    const updated = harness.service.onSnapshotUpdated(() => {});
    const invalidated = harness.service.onSnapshotInvalidated(() => {});

    expect(harness.service.getMetrics()).toMatchObject({
      snapshotUpdatedListenerCount: 1,
    });
    await harness.service.dispose();
    updated.unsubscribe();
    invalidated.unsubscribe();

    expect(harness.service.getMetrics()).toMatchObject({
      snapshotUpdatedListenerCount: 0,
    });
    const noopListener = () => {};
    const updatedFailure = captureSynchronousFailure(() =>
      harness.service.onSnapshotUpdated(noopListener),
    );
    const invalidatedFailure = captureSynchronousFailure(() =>
      harness.service.onSnapshotInvalidated(noopListener),
    );
    expect(updatedFailure).toMatchObject({
      name: "WorkspaceGitServiceDisposedError",
      message: "WorkspaceGitService is disposed",
    });
    expect(invalidatedFailure).toMatchObject({
      name: "WorkspaceGitServiceDisposedError",
      message: "WorkspaceGitService is disposed",
    });
  });
});
