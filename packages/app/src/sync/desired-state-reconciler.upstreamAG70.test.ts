import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDesiredStateReconciler } from "./desired-state-reconciler";

type ArchiveState = "active" | "archived";
interface SyncMeta {
  source: string;
}

class TransientSyncError extends Error {
  constructor(message = "transport unavailable") {
    super(message);
    this.name = "TransientSyncError";
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("DesiredStateReconciler upstream synchronization behavior", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("merges duplicate desired updates before applying a real batch to observed state", async () => {
    const observed = new Map<string, ArchiveState>([
      ["host:a", "active"],
      ["host:b", "active"],
      ["host:c", "active"],
    ]);
    const batchCalls: Array<
      Array<{ key: string; target: ArchiveState; meta: SyncMeta | undefined }>
    > = [];
    const singleCalls: Array<{ key: string; target: ArchiveState }> = [];

    const reconciler = createDesiredStateReconciler<ArchiveState, SyncMeta>({
      getObserved: (key) => observed.get(key),
      apply: async (key, target) => {
        singleCalls.push({ key, target });
        observed.set(key, target);
      },
      applyBatch: async (entries) => {
        batchCalls.push(
          entries.map(({ key, target, meta }) => ({
            key,
            target,
            meta,
          })),
        );
        for (const entry of entries) {
          observed.set(entry.key, entry.target);
        }
        return new Map<string, unknown>();
      },
    });

    reconciler.setDesiredBatch(
      [
        { key: "host:a", desired: "archived", meta: { source: "first-a" } },
        { key: "host:a", desired: "active", meta: { source: "latest-a" } },
        { key: "host:b", desired: "archived", meta: { source: "first-b" } },
        { key: "host:b", desired: "archived", meta: { source: "latest-b" } },
        { key: "host:c", desired: "archived", meta: { source: "archive-c" } },
      ],
      { immediate: true },
    );

    await Promise.all([
      reconciler.whenSettled("host:a"),
      reconciler.whenSettled("host:b"),
      reconciler.whenSettled("host:c"),
    ]);

    expect(batchCalls).toEqual([
      [
        { key: "host:b", target: "archived", meta: { source: "latest-b" } },
        { key: "host:c", target: "archived", meta: { source: "archive-c" } },
      ],
    ]);
    expect(singleCalls).toEqual([]);
    expect(observed).toEqual(
      new Map([
        ["host:a", "active"],
        ["host:b", "archived"],
        ["host:c", "archived"],
      ]),
    );
    expect(reconciler.getSnapshot()).toEqual(new Map());
    reconciler.dispose();
  });

  it("recovers a failed attempt and retries the same desired state without reporting an error", async () => {
    const observed = new Map<string, ArchiveState>([["host:a", "active"]]);
    const calls: Array<{ key: string; target: ArchiveState }> = [];
    const errors: unknown[] = [];
    let recoveryCount = 0;
    let releaseRecovery!: () => void;
    const recovery = new Promise<void>((resolve) => {
      releaseRecovery = resolve;
    });
    let firstAttempt = true;

    const reconciler = createDesiredStateReconciler<ArchiveState>({
      getObserved: (key) => observed.get(key),
      apply: async (key, target) => {
        calls.push({ key, target });
        if (firstAttempt) {
          firstAttempt = false;
          throw new TransientSyncError();
        }
        observed.set(key, target);
      },
      recoverOnError: (error) => {
        if (!(error instanceof TransientSyncError)) return undefined;
        recoveryCount += 1;
        return recovery;
      },
      onError: (_key, _desired, error) => {
        errors.push(error);
      },
    });

    reconciler.setDesired("host:a", "archived", { immediate: true });
    const settled = reconciler.whenSettled("host:a");
    await flushMicrotasks();

    expect(recoveryCount).toBe(1);
    expect(reconciler.getEntry("host:a")).toMatchObject({
      desired: "archived",
      phase: "scheduled",
    });

    releaseRecovery();
    await settled;

    expect(calls).toEqual([
      { key: "host:a", target: "archived" },
      { key: "host:a", target: "archived" },
    ]);
    expect(observed.get("host:a")).toBe("archived");
    expect(errors).toEqual([]);
    expect(reconciler.getEntry("host:a")).toBeUndefined();
    reconciler.dispose();
  });

  it("ignores an asynchronous recovery result after a newer desired state has converged", async () => {
    const observed = new Map<string, ArchiveState>([["host:a", "active"]]);
    const calls: Array<{ key: string; target: ArchiveState }> = [];
    const errors: unknown[] = [];
    let rejectFirst!: (error: Error) => void;
    let releaseRecovery!: () => void;
    const recovery = new Promise<void>((resolve) => {
      releaseRecovery = resolve;
    });
    let recoveryStarted = false;

    const reconciler = createDesiredStateReconciler<ArchiveState>({
      getObserved: (key) => observed.get(key),
      apply: (key, target) => {
        calls.push({ key, target });
        if (calls.length === 1) {
          return new Promise<void>((_resolve, reject) => {
            rejectFirst = reject;
          });
        }
        observed.set(key, target);
        return Promise.resolve();
      },
      recoverOnError: (error) => {
        if (!(error instanceof TransientSyncError)) return undefined;
        recoveryStarted = true;
        return recovery;
      },
      onError: (_key, _desired, error) => {
        errors.push(error);
      },
    });

    reconciler.setDesired("host:a", "archived", { immediate: true });
    const settled = reconciler.whenSettled("host:a");
    rejectFirst(new TransientSyncError("stale attempt"));
    await flushMicrotasks();

    expect(recoveryStarted).toBe(true);
    expect(reconciler.getEntry("host:a")).toMatchObject({
      desired: "archived",
      phase: "scheduled",
    });

    reconciler.setDesired("host:a", "active", { immediate: true });
    await settled;
    expect(reconciler.getEntry("host:a")).toBeUndefined();
    expect(calls).toEqual([{ key: "host:a", target: "archived" }]);

    releaseRecovery();
    await flushMicrotasks();

    expect(calls).toEqual([{ key: "host:a", target: "archived" }]);
    expect(observed.get("host:a")).toBe("active");
    expect(errors).toEqual([]);
    reconciler.dispose();
  });

  it("releases scheduled work and settles waiters when disposed", async () => {
    const observed = new Map<string, ArchiveState>([["host:a", "active"]]);
    const calls: Array<{ key: string; target: ArchiveState }> = [];
    let notificationCount = 0;

    const reconciler = createDesiredStateReconciler<ArchiveState>({
      getObserved: (key) => observed.get(key),
      getDispatchDelayMs: () => 500,
      apply: async (key, target) => {
        calls.push({ key, target });
        observed.set(key, target);
      },
    });
    reconciler.subscribe(() => {
      notificationCount += 1;
    });

    reconciler.setDesired("host:a", "archived");
    const notificationsBeforeDispose = notificationCount;
    const settled = reconciler.whenSettled("host:a");

    reconciler.dispose();
    await settled;
    vi.advanceTimersByTime(1_000);

    expect(calls).toEqual([]);
    expect(notificationCount).toBe(notificationsBeforeDispose);
    expect(reconciler.getEntry("host:a")).toBeUndefined();
    expect(reconciler.getSnapshot()).toEqual(new Map());
    expect(reconciler.setDesired("host:a", "archived", { immediate: true })).toBe(0);
  });
});
