import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createDesiredStateReconciler,
  type DesiredStateReconcilerOptions,
} from "./desired-state-reconciler";

type State = "active" | "archived";

class TransportError extends Error {}

async function settleMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function makeReconciler(
  overrides: Partial<DesiredStateReconcilerOptions<State, { source: string }>> = {},
) {
  const observed = new Map<string, State>();
  const calls: Array<{ key: string; target: State }> = [];
  const errors: Array<{ key: string; error: unknown }> = [];
  const converged: Array<{ key: string; state: State }> = [];
  const reconciler = createDesiredStateReconciler<State, { source: string }>({
    getObserved: (key) => observed.get(key),
    apply: async (key, target) => {
      calls.push({ key, target });
      observed.set(key, target);
    },
    onError: (key, _desired, error) => errors.push({ key, error }),
    onConverged: (key, state) => converged.push({ key, state }),
    getDispatchDelayMs: () => 100,
    ...overrides,
  });
  return { observed, calls, errors, converged, reconciler };
}

describe("desired state reconciler upstream Wave234 behavior", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("deduplicates a batch by key and flushes only the requested scheduled entry", async () => {
    const { observed, calls, reconciler } = makeReconciler();
    observed.set("a", "active");
    observed.set("b", "active");

    reconciler.setDesiredBatch([
      { key: "a", desired: "archived", meta: { source: "old" } },
      { key: "a", desired: "active", meta: { source: "latest" } },
      { key: "b", desired: "archived", meta: { source: "b" } },
    ]);

    expect(reconciler.getEntry("a")).toBeUndefined();
    expect(reconciler.getEntry("b")).toMatchObject({
      desired: "archived",
      phase: "scheduled",
      meta: { source: "b" },
    });
    reconciler.flush((key) => key === "b");
    await reconciler.whenSettled("b");
    expect(calls).toEqual([{ key: "b", target: "archived" }]);
    reconciler.dispose();
  });

  it("holds a successful RPC until observed catches up, then converges exactly once", async () => {
    const calls: Array<{ key: string; target: State }> = [];
    const { observed, converged, reconciler } = makeReconciler({
      apply: async (key, target) => {
        calls.push({ key, target });
      },
    });
    observed.set("host:a", "active");

    reconciler.setDesired("host:a", "archived", { immediate: true, meta: { source: "user" } });
    await settleMicrotasks();

    expect(calls).toEqual([{ key: "host:a", target: "archived" }]);
    expect(reconciler.getEntry("host:a")).toMatchObject({
      desired: "archived",
      phase: "scheduled",
      inFlightTarget: null,
    });
    reconciler.onObservedChange("host:a");
    expect(reconciler.getEntry("host:a")).toMatchObject({
      desired: "archived",
      phase: "scheduled",
      inFlightTarget: null,
      meta: { source: "user" },
    });

    observed.set("host:a", "archived");
    reconciler.onObservedChange("host:a");
    await reconciler.whenSettled("host:a");
    expect(reconciler.getEntry("host:a")).toBeUndefined();
    expect(converged).toEqual([{ key: "host:a", state: "archived" }]);
    reconciler.dispose();
  });

  it("retries a newer desired state after a stale in-flight success instead of converging on old observed state", async () => {
    let resolveFirst: () => void = () => undefined;
    const { observed, calls, reconciler } = makeReconciler({
      apply: (key, target) => {
        calls.push({ key, target });
        if (calls.length === 1) {
          return new Promise<void>((resolve) => {
            resolveFirst = () => resolve();
          });
        }
        observed.set(key, target);
        return Promise.resolve();
      },
    });
    observed.set("host:a", "active");

    reconciler.setDesired("host:a", "archived", { immediate: true });
    reconciler.setDesired("host:a", "active", { immediate: true });
    resolveFirst();
    await settleMicrotasks();

    expect(calls).toEqual([
      { key: "host:a", target: "archived" },
      { key: "host:a", target: "active" },
    ]);
    await reconciler.whenSettled("host:a");
    expect(reconciler.getEntry("host:a")).toBeUndefined();
    expect(observed.get("host:a")).toBe("active");
    reconciler.dispose();
  });

  it("keeps a transient failure held after recovery when the transport is still unavailable", async () => {
    let releaseRecovery: () => void = () => undefined;
    const recovery = new Promise<void>((resolve) => {
      releaseRecovery = resolve;
    });
    const { observed, calls, errors, reconciler } = makeReconciler({
      apply: async () => {
        throw new TransportError("offline");
      },
      recoverOnError: () => recovery,
      shouldHoldOnError: (error) => error instanceof TransportError,
    });
    observed.set("host:a", "active");

    reconciler.setDesired("host:a", "archived", { immediate: true });
    await settleMicrotasks();
    expect(reconciler.getEntry("host:a")).toMatchObject({
      desired: "archived",
      phase: "scheduled",
    });

    releaseRecovery();
    await settleMicrotasks();
    expect(calls).toEqual([]);
    expect(errors).toEqual([]);

    observed.set("host:a", "archived");
    reconciler.onObservedChange("host:a");
    expect(reconciler.getEntry("host:a")).toBeUndefined();
    reconciler.dispose();
  });

  it("reports every key when a batch transport call rejects as a whole", async () => {
    const batchError = new TransportError("batch offline");
    const errors: string[] = [];
    const observed = new Map<string, State>([
      ["a", "active"],
      ["b", "active"],
    ]);
    const reconciler = createDesiredStateReconciler<State>({
      getObserved: (key) => observed.get(key),
      apply: async () => undefined,
      applyBatch: async () => {
        throw batchError;
      },
      onError: (key, _desired, error) => {
        expect(error).toBe(batchError);
        errors.push(key);
      },
    });

    reconciler.setDesiredBatch(
      [
        { key: "a", desired: "archived" },
        { key: "b", desired: "archived" },
      ],
      { immediate: true },
    );
    await Promise.all([reconciler.whenSettled("a"), reconciler.whenSettled("b")]);

    expect(errors).toEqual(["a", "b"]);
    expect(reconciler.getSnapshot()).toEqual(new Map());
    reconciler.dispose();
  });

  it("removes a scheduled entry before its timer fires and resolves its waiter", async () => {
    const { observed, calls, reconciler } = makeReconciler();
    observed.set("a", "active");
    observed.set("b", "active");
    reconciler.setDesired("a", "archived");
    reconciler.setDesired("b", "archived");
    const settledA = reconciler.whenSettled("a");

    reconciler.clearWhere((key) => key === "a");
    await settledA;
    expect(reconciler.getEntry("a")).toBeUndefined();
    expect(reconciler.getEntry("b")).toMatchObject({ desired: "archived", phase: "scheduled" });

    vi.advanceTimersByTime(100);
    await reconciler.whenSettled("b");
    expect(calls).toEqual([{ key: "b", target: "archived" }]);
    reconciler.dispose();
  });
});
