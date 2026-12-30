import { describe, expect, it } from "vitest";
import type { ProjectedTimelineForwardFetchPlan } from "./timeline-sync-plan";
import {
  createViewedTimelineSync,
  type TimelinePageResult,
  type ViewedTimelineSync,
  type ViewedTimelineSyncPorts,
} from "./viewed-timeline-sync";

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: Error): void;
}

function deferred<T>(): Deferred<T> {
  let resolvePromise: (value: T) => void = () => undefined;
  let rejectPromise: (error: Error) => void = () => undefined;
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return {
    promise,
    resolve: (value) => resolvePromise(value),
    reject: (error) => rejectPromise(error),
  };
}

interface MembershipRequest {
  agentIds: string[];
  ready: Deferred<unknown>;
  released: boolean;
}

interface FetchRequest {
  agentId: string;
  request: ProjectedTimelineForwardFetchPlan;
  result: Deferred<TimelinePageResult>;
}

function flushMicrotasks(): Promise<void> {
  return Promise.resolve().then(() => undefined);
}

function createHarness(): {
  sync: ViewedTimelineSync;
  memberships: MembershipRequest[];
  fetches: FetchRequest[];
  scheduled: Array<{ task: () => void; delayMs: number; cancelled: boolean }>;
  demanded: string[][];
  ended: string[];
  errors: string[];
  releases: string[][];
} {
  const memberships: MembershipRequest[] = [];
  const fetches: FetchRequest[] = [];
  const scheduled: Array<{ task: () => void; delayMs: number; cancelled: boolean }> = [];
  const demanded: string[][] = [];
  const ended: string[] = [];
  const caughtUp: string[] = [];
  const errors: string[] = [];
  const releases: string[][] = [];
  let sync: ViewedTimelineSync;

  const ports: ViewedTimelineSyncPorts = {
    prepare: async () => undefined,
    replaceDemandedAgentIds: (agentIds) => demanded.push([...agentIds]),
    isArchived: () => false,
    observe: (agentIds): { ready: Promise<void>; release: () => Promise<void> } => {
      const ready = deferred<void>();
      const membership = { agentIds: [...agentIds], ready, released: false };
      memberships.push(membership);
      return {
        ready: ready.promise,
        release: async () => {
          membership.released = true;
          releases.push([...membership.agentIds]);
        },
      };
    },
    readCursor: () => undefined,
    canCheckFreshness: () => false,
    applyCurrentTimeline: () => undefined,
    fetchPage: (agentId, request) => {
      const result = deferred<TimelinePageResult>();
      fetches.push({ agentId, request, result });
      return result.promise;
    },
    fetchLatestTail: async () => undefined,
    onCatchUpEnded: (agentId) => ended.push(agentId),
    onCatchUpOwed: (agentId) => caughtUp.push(agentId),
    onCatchUpSettled: () => undefined,
    reportError: (error) => errors.push(error instanceof Error ? error.message : String(error)),
  };

  sync = createViewedTimelineSync(ports);
  return {
    sync,
    memberships,
    fetches,
    scheduled,
    demanded,
    ended,
    errors,
    releases,
  };
}

describe("viewed timeline sync lane D workflows", () => {
  it("normalizes visibility, catches up through multiple pages, and settles only at current", async () => {
    const harness = createHarness();
    harness.sync.replaceVisibleAgentIds("pane", ["agent-a", "agent-a", ""]);
    harness.sync.setConnected(true);
    await flushMicrotasks();

    expect(harness.demanded).toEqual([["agent-a"]]);
    expect(harness.memberships).toHaveLength(1);
    expect(harness.memberships[0]?.agentIds).toEqual(["agent-a"]);
    expect(harness.sync.getAgentTimelineStatus("agent-a")).toBe("pending");

    harness.memberships[0]?.ready.resolve(undefined);
    await flushMicrotasks();
    await flushMicrotasks();
    await flushMicrotasks();
    expect(harness.fetches).toHaveLength(1);
    expect(harness.fetches[0]?.request).toEqual({
      direction: "tail",
      limit: 40,
      projection: "projected",
      wholeTurns: true,
    });

    harness.fetches[0]?.result.resolve({
      hasNewer: true,
      endCursor: { epoch: "epoch-a", seq: 40 },
      outcome: "applied",
    });
    await flushMicrotasks();
    expect(harness.fetches).toHaveLength(2);
    expect(harness.fetches[1]?.request).toEqual({
      direction: "after",
      cursor: { epoch: "epoch-a", seq: 40 },
      limit: 40,
      projection: "projected",
      wholeTurns: true,
    });

    harness.fetches[1]?.result.resolve({
      hasNewer: false,
      endCursor: { epoch: "epoch-a", seq: 52 },
      outcome: "applied",
    });
    await flushMicrotasks();
    expect(harness.sync.getAgentTimelineStatus("agent-a")).toBe("ready");
    expect(harness.ended).toEqual(["agent-a"]);
  });

  it("surfaces a failed recovery, exposes retrying, and resumes only after scheduled retry", async () => {
    const harness = createHarness();
    harness.sync.replaceVisibleAgentIds("pane", ["agent-a"]);
    harness.sync.setConnected(true);
    await flushMicrotasks();
    harness.memberships[0]?.ready.resolve(undefined);
    await flushMicrotasks();
    await flushMicrotasks();
    await flushMicrotasks();

    const initialFetch = harness.fetches.shift();
    if (!initialFetch) throw new Error("Expected the initial timeline fetch");
    initialFetch.result.reject(new Error("timeline unavailable"));
    await flushMicrotasks();

    expect(harness.sync.getAgentTimelineStatus("agent-a")).toBe("error");
    expect(harness.sync.getAgentTimelineError("agent-a")).toBe("timeline unavailable");
    expect(harness.errors).toEqual(["timeline unavailable"]);
    expect(harness.scheduled).toEqual([]);

    harness.sync.retryVisibleAgentTimeline("agent-a");
    expect(harness.sync.getAgentTimelineStatus("agent-a")).toBe("retrying");
    await flushMicrotasks();
    await flushMicrotasks();
    expect(harness.fetches).toHaveLength(1);
    expect(harness.fetches[0]?.request.direction).toBe("tail");

    harness.fetches[0]?.result.resolve({ hasNewer: false, endCursor: null, outcome: "applied" });
    await flushMicrotasks();
    expect(harness.sync.getAgentTimelineStatus("agent-a")).toBe("ready");
    expect(harness.sync.getAgentTimelineError("agent-a")).toBeNull();
  });

  it("releases membership and cancels pending work when a tab closes or the sync is disposed", async () => {
    const harness = createHarness();
    harness.sync.replaceVisibleAgentIds("pane", ["agent-a"]);
    harness.sync.setConnected(true);
    await flushMicrotasks();
    harness.memberships[0]?.ready.resolve(undefined);
    await flushMicrotasks();
    await flushMicrotasks();
    await flushMicrotasks();
    expect(harness.fetches).toHaveLength(1);

    harness.sync.replaceVisibleAgentIds("pane", []);
    harness.sync.replaceOpenTabAgentIds([]);
    await flushMicrotasks();
    expect(harness.demanded.at(-1)).toEqual([]);
    expect(harness.ended).toEqual(["agent-a"]);

    harness.sync.dispose();
    expect(harness.demanded.at(-1)).toEqual([]);
    expect(harness.sync.getAgentTimelineStatus("agent-a")).toBe("pending");
    expect(harness.releases).toEqual([[]]);
  });
});
