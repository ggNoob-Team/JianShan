import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectedTimelineForwardFetchPlan } from "./timeline-sync-plan";
import {
  createViewedTimelineSync,
  type TimelinePageResult,
  type TimelineFreshness,
  FRESHNESS_CHECK_QUIET_MS,
  createTimelineReplica,
  createViewedTimelineOwner,
  type TimelineResponsePayload,
  type ViewedTimelineOwner,
  type ViewedTimelineOwnerPorts,
  type ViewedTimelineSyncPorts,
} from "./viewed-timeline-sync";

import { selectAgentTimelineState, useSessionStore, type Agent } from "@/stores/session-store";
import type { CachedTimeline } from "@/runtime/replica-cache";
import {
  createInitDeferred,
  getInitDeferred,
  getInitKey,
  resolveInitDeferred,
} from "@/utils/agent-initialization";

vi.hoisted(async () => {
  const { indexedDB, IDBKeyRange } = await import("fake-indexeddb");
  vi.stubGlobal("indexedDB", indexedDB);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});
const disposables = new Set<{ dispose(): void }>();
const servers = new Set<string>();
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  for (const instance of disposables) instance.dispose();
  disposables.clear();
  for (const serverId of servers) {
    resolveInitDeferred(getInitKey(serverId, "shared"));
    useSessionStore.getState().clearSession(serverId);
  }
  servers.clear();
  vi.useRealTimers();
});
afterAll(() => {
  vi.unstubAllGlobals();
});
function dispose(instance: { dispose(): void }) {
  disposables.delete(instance);
  instance.dispose();
}
function deferred<T>() {
  return Promise.withResolvers<T>();
}
type Deferred<T> = ReturnType<typeof deferred<T>>;
async function tick(ms = 0) {
  await vi.advanceTimersByTimeAsync(ms);
}
interface Membership {
  ids: string[];
  cursors?: Record<string, { epoch: string; seq: number }>;
  ready: Deferred<{ timelines?: Record<string, TimelineFreshness> } | void>;
  released: boolean;
}
interface Fetch {
  agentId: string;
  request: ProjectedTimelineForwardFetchPlan;
  result: Deferred<TimelinePageResult>;
}
function createHarness(options: { freshness?: boolean; archived?: Set<string> } = {}) {
  const memberships: Membership[] = [];
  const fetches: Fetch[] = [];
  const demanded: string[][] = [];
  const releases: string[][] = [];
  const current: string[] = [];
  const owed: string[] = [];
  const settled: string[] = [];
  const ended: string[] = [];
  const errors: string[] = [];
  const cursors = new Map<string, { epoch: string; endSeq: number }>();
  const cacheLoads: string[] = [];
  const cacheGate = new Map<string, Deferred<void>>();
  const archived = options.archived ?? new Set<string>();
  const ports: ViewedTimelineSyncPorts = {
    prepare: async (agentId) => {
      cacheLoads.push(agentId);
      await cacheGate.get(agentId)?.promise;
    },
    isArchived: (agentId) => archived.has(agentId),
    replaceDemandedAgentIds: (ids) => demanded.push([...ids]),
    canCheckFreshness: () => options.freshness === true,
    observe: (ids, incomingCursors) => {
      const membership: Membership = {
        ids: [...ids],
        cursors: incomingCursors,
        ready: deferred<{ timelines?: Record<string, TimelineFreshness> } | void>(),
        released: false,
      };
      memberships.push(membership);
      return {
        ready: membership.ready.promise,
        release: async () => {
          membership.released = true;
          releases.push([...membership.ids]);
        },
      };
    },
    applyCurrentTimeline: (agentId) => current.push(agentId),
    readCursor: (agentId) => cursors.get(agentId),
    fetchPage: (agentId, request) => {
      const result = deferred<TimelinePageResult>();
      fetches.push({ agentId, request, result });
      return result.promise;
    },
    fetchLatestTail: async (agentId) => {
      current.push(`tail:${agentId}`);
    },
    onCatchUpEnded: (agentId) => ended.push(agentId),
    onCatchUpOwed: (agentId) => owed.push(agentId),
    onCatchUpSettled: (agentId) => settled.push(agentId),
    reportError: (error) => errors.push(error instanceof Error ? error.message : String(error)),
  };
  const sync = createViewedTimelineSync(ports);
  disposables.add(sync);
  return {
    sync,
    memberships,
    fetches,
    demanded,
    releases,
    current,
    owed,
    settled,
    ended,
    errors,
    cursors,
    cacheLoads,
    cacheGate,
  };
}
async function acknowledgeMembership(
  harness: ReturnType<typeof createHarness>,
  timelines?: Record<string, TimelineFreshness>,
) {
  const membership = harness.memberships.at(-1);
  if (!membership) throw new Error("Expected a pending membership");
  membership.ready.resolve(timelines ? { timelines } : undefined);
  await tick();
  return membership;
}
function answer(
  harness: ReturnType<typeof createHarness>,
  input: Partial<TimelinePageResult> = {},
) {
  const fetch = harness.fetches.shift();
  if (!fetch) throw new Error("Expected a pending timeline fetch");
  fetch.result.resolve({ hasNewer: false, endCursor: null, outcome: "applied", ...input });
  return fetch;
}

describe("multi-pane timeline ownership", () => {
  it("deduplicates pane sources and retains an archived chat until its last visible source leaves", async () => {
    const archived = new Set<string>();
    const h = createHarness({ archived });
    const { sync } = h;
    sync.replaceOpenTabAgentIds(["never-opened"]);
    sync.replaceVisibleAgentIds("left-pane", ["shared", "a", "a"]);
    sync.replaceVisibleAgentIds("right-pane", ["b", "shared"]);
    sync.setConnected(true);
    await tick();
    expect(h.demanded).toEqual([
      ["a", "shared"],
      ["a", "b", "shared"],
    ]);
    expect(h.memberships.map((m) => m.ids)).toEqual([["a", "b", "shared"]]);
    await acknowledgeMembership(h);
    expect(h.fetches.map((f) => f.agentId)).toEqual(["a", "b", "shared"]);
    answer(h);
    answer(h);
    answer(h);
    await tick();
    expect(h.ended).toEqual(["a", "b", "shared"]);
    sync.replaceVisibleAgentIds("left-pane", ["b"]);
    expect(sync.isVisible("a")).toBe(false);
    expect(sync.getAgentTimelineStatus("a")).toBe("ready");
    archived.add("shared");
    sync.archiveChanged();
    sync.replaceOpenTabAgentIds(["b"]);
    expect(sync.isVisible("shared")).toBe(true);
    expect(h.demanded.at(-1)).toEqual(["b", "shared"]);
    await acknowledgeMembership(h);
    sync.replaceVisibleAgentIds("right-pane", []);
    expect(h.demanded.at(-1)).toEqual(["b"]);
    await acknowledgeMembership(h);
    expect(h.ended).toEqual(["a", "b", "shared", "a", "shared"]);
    expect(h.fetches).toEqual([]);
    dispose(sync);
    expect(h.releases).toEqual([["a", "b", "shared"], ["b", "shared"], ["b"]]);
    expect(h.demanded.at(-1)).toEqual([]);
  });

  it("ignores the first generation's late rejection and releases each superseded subscription at its successor's answer", async () => {
    const h = createHarness({ freshness: true });
    h.cursors.set("a", { epoch: "ea", endSeq: 4 });
    h.cursors.set("b", { epoch: "eb", endSeq: 9 });
    h.sync.setConnected(true);
    h.sync.replaceVisibleAgentIds("workspace", ["a"]);
    await tick();
    h.sync.replaceVisibleAgentIds("workspace", ["b"]);
    await tick();
    h.sync.replaceOpenTabAgentIds(["b"]);
    await tick();
    expect(h.memberships.map((m) => m.ids)).toEqual([["a"], ["a", "b"], ["b"]]);
    expect(h.releases).toEqual([]);
    await acknowledgeMembership(h, { b: "current" });
    expect(h.releases).toEqual([["a", "b"]]);
    h.memberships[1].ready.resolve({ timelines: { a: "current", b: "behind" } });
    h.memberships[0].ready.reject(new Error("retired connection"));
    await tick(FRESHNESS_CHECK_QUIET_MS);
    expect(h.sync.getAgentTimelineStatus("b")).toBe("ready");
    expect(h.sync.getAgentTimelineStatus("a")).toBe("checking");
    expect(h.errors).toEqual([]);
    expect(h.current).toEqual(["b"]);
    expect(h.fetches).toEqual([]);
    dispose(h.sync);
    expect(h.releases).toEqual([["a", "b"], ["a"], ["b"]]);
  });

  it("times quiet checks separately from cache preparation and distinguishes a missing cursor from an explicit behind result", async () => {
    const h = createHarness({ freshness: true });
    const wait = deferred<void>();
    h.cacheGate.set("uncached", wait);
    h.cursors.set("current", { epoch: "x", endSeq: 12 });
    h.cursors.set("behind", { epoch: "y", endSeq: 7 });
    const changed = vi.fn();
    const stop = h.sync.subscribe(changed);
    h.sync.setConnected(true);
    h.sync.replaceVisibleAgentIds("panes", ["current", "uncached", "behind"]);
    await tick(1200);
    expect(h.memberships).toHaveLength(0);
    expect(h.sync.getAgentTimelineStatus("behind")).toBe("checking");
    wait.reject(new Error("cache read failed"));
    await tick();
    expect(h.errors).toEqual(["cache read failed"]);
    expect(h.memberships[0].cursors).toEqual({
      current: { epoch: "x", seq: 12 },
      behind: { epoch: "y", seq: 7 },
    });
    await tick(FRESHNESS_CHECK_QUIET_MS - 1);
    expect(h.sync.getAgentTimelineStatus("uncached")).toBe("checking");
    expect(h.sync.getAgentTimelineStatus("current")).toBe("checking");
    await tick(1);
    expect(h.sync.getAgentTimelineStatus("uncached")).toBe("pending");
    expect(h.sync.getAgentTimelineStatus("current")).toBe("pending");
    await acknowledgeMembership(h, { current: "current", behind: "behind" });
    expect(h.current).toEqual(["current"]);
    expect(h.fetches.map((f) => [f.agentId, f.request])).toEqual([
      [
        "behind",
        {
          direction: "after",
          cursor: { epoch: "y", seq: 7 },
          limit: 40,
          projection: "projected",
          wholeTurns: true,
        },
      ],
      ["uncached", { direction: "tail", limit: 40, projection: "projected", wholeTurns: true }],
    ]);
    stop();
    changed.mockClear();
    answer(h);
    answer(h);
    await tick();
    expect(h.ended).toEqual(["current", "behind", "uncached"]);
    expect(changed).toHaveBeenCalledTimes(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reconnects after foreground revalidation and gives a queued gap priority over the obsolete freshness answer", async () => {
    const h = createHarness({ freshness: true });
    h.cursors.set("agent", { epoch: "E", endSeq: 4 });
    const { sync } = h;
    sync.replaceVisibleAgentIds("pane", ["agent"]);
    sync.setConnected(true);
    await tick();
    await acknowledgeMembership(h, { agent: "current" });
    sync.setActive(false);
    sync.setActive(true);
    await tick(1000);
    expect(sync.getAgentTimelineStatus("agent")).toBe("checking");
    sync.setConnected(false);
    sync.setConnected(true);
    await tick(1000);
    expect(sync.getAgentTimelineStatus("agent")).toBe("reattaching");
    expect(h.memberships.map((m) => m.cursors)).toEqual(
      Array(3).fill({ agent: { epoch: "E", seq: 4 } }),
    );
    sync.recoverGap("agent", { epoch: "E", endSeq: 5 });
    h.memberships[1].ready.resolve({ timelines: { agent: "current" } });
    await acknowledgeMembership(h, { agent: "current" });
    expect(h.current).toEqual(["agent"]);
    expect(h.fetches.map((f) => f.request)).toEqual([
      {
        direction: "after",
        cursor: { epoch: "E", seq: 5 },
        limit: 40,
        projection: "projected",
        wholeTurns: true,
      },
    ]);
    answer(h);
    await tick();
    expect(sync.getAgentTimelineStatus("agent")).toBe("ready");
    expect(h.demanded).toEqual([["agent"]]);
    dispose(sync);
    expect(h.memberships.map((m) => m.released)).toEqual([true, true, true]);
    expect(h.releases).toHaveLength(3);
  });

  it("reserves two hidden slots, promotes a parked gap on workspace switch and ignores the old visible page after closure", async () => {
    const h = createHarness();
    const { sync } = h;
    sync.replaceVisibleAgentIds("pane", ["a", "b", "c"]);
    sync.replaceVisibleAgentIds("pane", ["visible"]);
    sync.setConnected(true);
    await tick();
    await acknowledgeMembership(h);
    expect(h.fetches.map((f) => f.agentId)).toEqual(["visible"]);
    sync.setActive(false);
    expect(h.fetches.map((f) => f.agentId)).toEqual(["visible", "a", "b"]);
    sync.recoverGap("c", { epoch: "C", endSeq: 4 });
    h.cursors.set("c", { epoch: "C", endSeq: 8 });
    sync.replaceVisibleAgentIds("pane", ["c"]);
    expect(h.fetches[3].request).toEqual({
      direction: "after",
      cursor: { epoch: "C", seq: 8 },
      limit: 40,
      projection: "projected",
      wholeTurns: true,
    });
    sync.replaceOpenTabAgentIds(["a", "b", "c"]);
    await acknowledgeMembership(h);
    h.fetches[0].result.resolve({
      outcome: "applied",
      hasNewer: true,
      endCursor: { epoch: "old", seq: 1 },
    });
    h.fetches[1].result.resolve({
      outcome: "discarded",
      hasNewer: true,
      endCursor: { epoch: "old", seq: 2 },
    });
    h.fetches[2].result.resolve({ outcome: "applied", hasNewer: false, endCursor: null });
    h.fetches[3].result.resolve({ outcome: "applied", hasNewer: false, endCursor: null });
    await tick();
    expect(h.fetches.map((f) => f.agentId)).toEqual(["visible", "a", "b", "c"]);
    expect(h.ended).toEqual(["visible", "b", "c"]);
    expect(h.settled).toEqual(["b", "c"]);
    expect(sync.getAgentTimelineStatus("c")).toBe("ready");
  });

  it("forgets an archived chat on hide and prepares it again even when a prior cache load finishes late", async () => {
    const archived = new Set(["history"]);
    const h = createHarness({ archived, freshness: true });
    const initial = deferred<void>();
    h.cacheGate.set("history", initial);
    h.sync.setConnected(true);
    h.sync.replaceVisibleAgentIds("pane", ["history"]);
    h.sync.replaceVisibleAgentIds("pane", []);
    expect(h.demanded).toEqual([["history"], []]);
    const second = deferred<void>();
    h.cacheGate.set("history", second);
    h.sync.replaceVisibleAgentIds("pane", ["history"]);
    initial.resolve();
    await tick();
    expect(h.cacheLoads).toEqual(["history", "history"]);
    expect(h.memberships).toEqual([]);
    h.cursors.set("history", { epoch: "fresh", endSeq: 8 });
    second.resolve();
    await tick();
    expect(h.memberships[0].cursors).toEqual({ history: { epoch: "fresh", seq: 8 } });
    await acknowledgeMembership(h, { history: "current" });
    expect(h.current).toEqual(["history"]);
    expect(h.fetches).toEqual([]);
    h.sync.replaceVisibleAgentIds("pane", []);
    await tick();
    expect(h.demanded).toEqual([["history"], [], ["history"], []]);
  });

  it("deduplicates concurrent gap repairs and ignores an obsolete page error after a newer cursor wins", async () => {
    const h = createHarness();
    h.cursors.set("chat", { epoch: "A", endSeq: 2 });
    h.sync.setConnected(true);
    h.sync.replaceVisibleAgentIds("pane", ["chat"]);
    await tick();
    await acknowledgeMembership(h);
    h.sync.recoverGap("chat", { epoch: "A", endSeq: 2 });
    h.sync.recoverGap("chat", { epoch: "A", endSeq: 1 });
    expect(h.fetches).toHaveLength(1);
    h.sync.recoverGap("chat", { epoch: "B", endSeq: 2 });
    h.sync.recoverGap("chat", { epoch: "B", endSeq: 2 });
    expect(h.fetches.map((f) => f.request)).toEqual(
      ["A", "B"].map((epoch) => ({
        direction: "after",
        cursor: { epoch, seq: 2 },
        limit: 40,
        projection: "projected",
        wholeTurns: true,
      })),
    );
    h.fetches[1].result.resolve({
      hasNewer: false,
      endCursor: { epoch: "B", seq: 8 },
      outcome: "applied",
    });
    await tick();
    h.fetches[0].result.reject(new Error("stale"));
    await tick();
    expect(h.ended).toEqual(["chat"]);
    expect(h.errors).toEqual([]);
    expect(h.sync.getAgentTimelineStatus("chat")).toBe("ready");
  });

  it("reports incomplete pagination, shares a manual retry and prevents a disconnected retry from settling its successor", async () => {
    const h = createHarness({ freshness: true });
    const { sync } = h;
    sync.setConnected(true);
    sync.replaceVisibleAgentIds("pane", ["chat"]);
    await tick();
    await acknowledgeMembership(h);
    answer(h, { hasNewer: true });
    await tick();
    expect(sync.getAgentTimelineError("chat")).toBe(
      "Timeline page for chat hasNewer without an end cursor",
    );
    sync.retryVisibleAgentTimeline("chat");
    sync.retryVisibleAgentTimeline("chat");
    expect(sync.getAgentTimelineStatus("chat")).toBe("retrying");
    expect(h.fetches).toHaveLength(1);
    sync.setConnected(false);
    sync.retryVisibleAgentTimeline("chat");
    expect(sync.getAgentTimelineStatus("chat")).toBe("reattaching");
    expect(sync.getAgentTimelineError("chat")).toBeNull();
    sync.setConnected(true);
    await tick();
    await acknowledgeMembership(h);
    expect(h.fetches).toHaveLength(2);
    answer(h, { outcome: "overflow" });
    await tick();
    expect(h.current).toEqual([]);
    expect(h.ended).toEqual([]);
    answer(h);
    await tick();
    expect(sync.getAgentTimelineStatus("chat")).toBe("ready");
    expect(h.ended).toEqual(["chat"]);
  });

  it("retries a failed membership once for duplicate taps and treats a new gap after reattachment independently", async () => {
    const h = createHarness({ freshness: true });
    h.cursors.set("agent", { epoch: "e", endSeq: 6 });
    const { sync } = h;
    sync.setConnected(true);
    sync.replaceVisibleAgentIds("pane", ["agent"]);
    await tick();
    h.memberships[0].ready.reject(new Error("directory offline"));
    await tick();
    expect(sync.getAgentTimelineStatus("agent")).toBe("error");
    expect(sync.getAgentTimelineError("agent")).toBe("directory offline");
    sync.retryVisibleAgentTimeline("agent");
    sync.retryVisibleAgentTimeline("agent");
    await tick();
    expect(h.memberships).toHaveLength(2);
    expect(sync.getAgentTimelineStatus("agent")).toBe("retrying");
    await acknowledgeMembership(h, { agent: "current" });
    expect(h.releases).toEqual([["agent"]]);
    sync.recoverGap("agent", { epoch: "e", endSeq: 6 });
    h.fetches[0].result.reject(new Error("new gap"));
    await tick();
    expect(h.errors).toEqual(["directory offline", "new gap"]);
    sync.setActive(false);
    sync.setActive(true);
    await tick();
    expect(h.fetches).toHaveLength(2);
    expect(sync.getAgentTimelineStatus("agent")).toBe("pending");
    h.fetches[1].result.resolve({ hasNewer: false, endCursor: null, outcome: "applied" });
    await tick();
    expect(sync.getAgentTimelineStatus("agent")).toBe("ready");
  });
});

const stamp = new Date("2026-12-02T10:00:00.000Z");
const held = { turnId: "turn", startedAt: stamp };
function agent(serverId: string, workspaceId: string): Agent {
  return {
    serverId,
    id: "shared",
    workspaceId,
    provider: "codex",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: stamp,
    updatedAt: stamp,
    lastUserMessageAt: null,
    lastActivityAt: stamp,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: "Shared",
    cwd: "/repo",
    model: null,
    parentAgentId: null,
    labels: {},
  };
}
function cached(text: string, seq: number): CachedTimeline {
  return {
    agentId: "shared",
    items: [
      {
        kind: "assistant_message",
        text,
        id: `row-${seq}`,
        turnId: "turn",
        timestamp: stamp,
        timelineCursor: { epoch: "version", seq, anchorSeq: seq },
      },
    ],
    range: { epoch: "version", startSeq: seq, endSeq: seq },
    unsettledTurn: held,
    hasOlder: true,
  };
}
function page(text: string, seq: number): TimelineResponsePayload {
  const cursor = { epoch: "version", seq };
  return {
    agentId: "shared",
    agent: null,
    requestId: `page-${seq}`,
    projection: "projected",
    direction: "tail",
    epoch: "version",
    window: { minSeq: 1, maxSeq: seq, nextSeq: seq + 1 },
    startCursor: cursor,
    endCursor: cursor,
    hasOlder: true,
    hasNewer: false,
    gap: false,
    staleCursor: false,
    reset: false,
    error: null,
    entries: [
      {
        provider: "codex",
        timestamp: stamp.toISOString(),
        turnId: "turn",
        item: { type: "assistant_message", text, messageId: `row-${seq}` },
        seqStart: seq,
        seqEnd: seq,
        sourceSeqRanges: [{ startSeq: seq, endSeq: seq }],
        collapsed: [],
      },
    ],
  };
}
function setupOwner(serverId: string, overrides: Partial<ViewedTimelineOwnerPorts> = {}) {
  servers.add(serverId);
  const store = useSessionStore.getState();
  store.initializeSession(serverId, null);
  const session = () => useSessionStore.getState().sessions[serverId];
  const state = () => selectAgentTimelineState(session(), "shared");
  const read = vi
    .fn<(host: string, id: string) => Promise<CachedTimeline | undefined>>()
    .mockResolvedValue(undefined);
  const commit = vi.fn<(host: string, id: string, value: CachedTimeline) => void>();
  const prepare = vi.fn(async () => {});
  const replica = createTimelineReplica({
    serverId,
    storage: { readTimeline: read, commitTimeline: commit },
    prepareAgent: prepare,
  });
  const demand = vi.fn();
  const errors = vi.fn();
  const turns = vi.fn();
  const released = vi.fn(async () => {});
  const observe = vi.fn<ViewedTimelineOwnerPorts["observe"]>(() => ({
    ready: Promise.resolve({ timelines: { shared: "current" } }),
    release: released,
  }));
  const fetch = vi.fn<ViewedTimelineOwnerPorts["fetchPage"]>(async () => {
    throw new Error("Unexpected history fetch");
  });
  const owner: ViewedTimelineOwner = createViewedTimelineOwner({
    serverId,
    replica,
    replaceDemandedAgentIds: demand,
    applyTurnLiveness: turns,
    ports: {
      canCheckFreshness: () => true,
      readCursor: (id) => session().agentTimelineCursor.get(id),
      observe,
      fetchPage: fetch,
      fetchLatestTail: async () => {
        throw new Error("Unexpected tail replacement");
      },
      reportError: errors,
      ...overrides,
    },
  });
  disposables.add(owner);
  return {
    serverId,
    session,
    state,
    owner,
    replica,
    read,
    prepare,
    commit,
    demand,
    observe,
    fetch,
    errors,
    turns,
    released,
  };
}

describe("viewed timeline owner with a real session replica", () => {
  it("shares the route and two panels' cold read, confirms the disk cursor without a fetch and settles the turn that ended offline", async () => {
    const h = setupOwner("current-host");
    const disk = deferred<CachedTimeline>();
    const store = useSessionStore.getState();
    store.setAgents(h.serverId, new Map([["shared", agent(h.serverId, "main")]]));
    h.read.mockReturnValueOnce(disk.promise);
    const route = h.replica.prepare("shared");
    h.owner.setConnected(true);
    h.owner.replaceVisibleAgentIds("main", ["shared"]);
    h.owner.replaceVisibleAgentIds("split", ["shared"]);
    await tick(1000);
    expect(h.read.mock.calls).toEqual([[h.serverId, "shared"]]);
    expect(h.prepare.mock.calls).toEqual([["shared"]]);
    expect(h.observe).toHaveBeenCalledTimes(0);
    disk.resolve(cached("cached reply", 4));
    await route;
    await tick();
    expect(h.observe.mock.calls).toEqual([[["shared"], { shared: { epoch: "version", seq: 4 } }]]);
    expect(h.owner.getAgentTimelineStatus("shared")).toBe("ready");
    expect(h.state()).toMatchObject({
      status: "synced",
      range: { epoch: "version", startSeq: 4, endSeq: 4 },
      items: [{ text: "cached reply" }],
    });
    expect(h.replica.readCursor("shared")).toBeUndefined();
    expect(h.session().agentTimelineUnsettledTurn.has("shared")).toBe(false);
    expect(h.commit).toHaveBeenCalledWith(
      h.serverId,
      "shared",
      expect.objectContaining({
        range: { epoch: "version", startSeq: 4, endSeq: 4 },
        items: [expect.objectContaining({ text: "cached reply" })],
      }),
    );
    h.owner.setConnected(false);
    h.owner.setConnected(true);
    await tick();
    expect(h.observe).toHaveBeenCalledTimes(2);
    expect(h.released).toHaveBeenCalledTimes(1);
    expect(h.fetch).toHaveBeenCalledTimes(0);
    expect(h.errors.mock.calls).toEqual([]);
  });

  it("does not let an older cache or its unsettled turn replace a more recent live paint or a settled server page", async () => {
    const h = setupOwner("paint-race");
    const disk = deferred<CachedTimeline>();
    const store = useSessionStore.getState();
    const painted = cached("preview", 1).items;
    store.setAgentStreamState(h.serverId, "shared", { tail: painted });
    h.read.mockReturnValueOnce(disk.promise);
    const preparing = h.replica.prepare("shared");
    const live = cached("latest", 2).items;
    store.setAgentStreamState(h.serverId, "shared", { tail: live });
    disk.resolve({ ...cached("stale", 1), range: null });
    await preparing;
    expect(h.state()).toEqual({ status: "painted", items: live });
    expect(h.session().agentStreamTail.get("shared")).toBe(live);
    const guarded = deferred<CachedTimeline>();
    h.read.mockReturnValueOnce(guarded.promise);
    const again = h.replica.prepare("shared");
    expect(h.owner.applyTimelineResponse({ ...page("online", 9), reset: true })).toBe("applied");
    guarded.resolve(cached("older", 4));
    await again;
    expect(h.state()).toMatchObject({
      status: "synced",
      range: { endSeq: 9 },
      items: [{ text: "online" }],
    });
    expect(h.session().agentTimelineUnsettledTurn.has("shared")).toBe(false);
    expect(h.read).toHaveBeenCalledTimes(2);
  });

  it("keeps overlapping agent IDs isolated while one workspace drops out during cache preparation and reopens on a new range", async () => {
    const left = setupOwner("laptop");
    const right = setupOwner("desktop");
    const store = useSessionStore.getState();
    for (const host of [left, right]) {
      store.setAgents(host.serverId, new Map([["shared", agent(host.serverId, "removed")]]));
      store.setHasHydratedAgents(host.serverId, true);
    }
    const slow = deferred<CachedTimeline>();
    left.read.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(cached("reopened", 12));
    right.read.mockResolvedValue(cached("still visible", 8));
    left.owner.replaceVisibleAgentIds("workspace-1", ["shared"]);
    right.owner.replaceVisibleAgentIds("workspace-1", ["shared"]);
    await tick();
    await right.replica.prepare("shared");
    expect(right.read).toHaveBeenCalledTimes(1);
    expect(right.replica.readCursor("shared")).toEqual({ epoch: "version", endSeq: 8 });
    store.setHasHydratedWorkspaces(left.serverId, true);
    left.owner.replaceVisibleAgentIds("workspace-1", []);
    slow.resolve(cached("old", 2));
    await tick();
    expect(left.state()).toEqual({ status: "cold" });
    expect(left.replica.readRange("shared")).toBeUndefined();
    expect(left.owner.applyTimelineResponse(page("late response", 8))).toBe("discarded");
    left.owner.applyStreamEvent("shared", {
      timestamp: stamp,
      epoch: undefined,
      seq: undefined,
      event: { type: "turn_started", provider: "codex", turnId: "ignored" },
    });
    expect(left.turns.mock.calls).toEqual([]);
    expect(left.commit.mock.calls).toEqual([]);
    expect(left.demand.mock.calls).toEqual([[["shared"]], [[]]]);
    left.owner.replaceVisibleAgentIds("history", ["shared"]);
    await tick();
    expect(left.state()).toEqual({ status: "painted", items: cached("reopened", 12).items });
    expect(left.read).toHaveBeenCalledTimes(2);
    left.owner.replaceVisibleAgentIds("history", []);
    expect(left.state()).toEqual({ status: "cold" });
    expect(right.state()).toEqual({ status: "painted", items: cached("still visible", 8).items });
    expect(right.demand.mock.calls).toEqual([[["shared"]]]);
  });

  it("replaces an overflowing resume exactly once and leaves the next ordinary tail incremental", async () => {
    const replacement = deferred<TimelineResponsePayload>();
    const latest = vi.fn<ViewedTimelineOwnerPorts["fetchLatestTail"]>(async () => {
      h.owner.applyTimelineResponse(await replacement.promise);
    });
    const h = setupOwner("overflow", { fetchLatestTail: latest });
    h.read.mockResolvedValue(cached("before", 2));
    h.fetch.mockResolvedValueOnce({
      outcome: "overflow",
      hasNewer: true,
      endCursor: { epoch: "version", seq: 5 },
    });
    h.observe.mockReturnValueOnce({
      ready: Promise.resolve({ timelines: { shared: "behind" } }),
      release: h.released,
    });
    h.owner.setConnected(true);
    h.owner.replaceVisibleAgentIds("chat", ["shared"]);
    await tick();
    expect(h.fetch.mock.calls).toEqual([
      [
        "shared",
        {
          direction: "after",
          projection: "projected",
          wholeTurns: true,
          cursor: { epoch: "version", seq: 2 },
          limit: 40,
        },
        { discardOnOverflow: true },
      ],
    ]);
    expect(latest.mock.calls).toEqual([["shared"]]);
    expect(h.owner.getAgentTimelineStatus("shared")).toBe("pending");
    expect(h.commit.mock.calls).toEqual([]);
    replacement.resolve(page("authoritative", 3));
    await tick();
    expect(h.state()).toMatchObject({
      status: "synced",
      items: [{ text: "authoritative" }],
      range: { startSeq: 3, endSeq: 3 },
    });
    expect(h.owner.getAgentTimelineStatus("shared")).toBe("ready");
    expect(h.owner.applyTimelineResponse(page("newest", 4))).toBe("applied");
    expect(h.session().agentTimelineCursor.get("shared")).toMatchObject({ startSeq: 3, endSeq: 4 });
    expect(h.errors.mock.calls).toEqual([]);
  });

  it("rejects a failing initialization without a cache write, resolves the next initialization and commits live output before turn close", async () => {
    const h = setupOwner("init");
    const store = useSessionStore.getState();
    const key = getInitKey(h.serverId, "shared");
    store.setInitializingAgents(
      h.serverId,
      new Map([
        ["shared", true],
        ["sibling", true],
      ]),
    );
    const failed = createInitDeferred(key, "tail");
    const rejected = expect(failed.promise).rejects.toThrow("temporarily offline");
    h.owner.applyTimelineResponse({ ...page("ignored", 1), error: "temporarily offline" });
    await rejected;
    expect(h.session().initializingAgents).toEqual(
      new Map([
        ["shared", false],
        ["sibling", true],
      ]),
    );
    expect(getInitDeferred(key)).toBeUndefined();
    expect(h.commit.mock.calls).toEqual([]);
    store.setInitializingAgents(
      h.serverId,
      new Map([
        ["shared", true],
        ["sibling", true],
      ]),
    );
    const next = createInitDeferred(key, "tail");
    h.owner.applyTimelineResponse(page("settled", 1));
    await next.promise;
    expect(h.session().initializingAgents.get("shared")).toBe(false);
    expect(getInitDeferred(key)).toBeUndefined();
    h.owner.applyStreamEvent("shared", {
      timestamp: stamp,
      epoch: undefined,
      seq: undefined,
      event: { type: "turn_started", provider: "codex", turnId: "live" },
    });
    h.owner.applyStreamEvent("shared", {
      timestamp: stamp,
      epoch: "version",
      seq: 2,
      event: {
        type: "timeline",
        provider: "codex",
        turnId: "live",
        item: { type: "assistant_message", text: "final text", messageId: "live-reply" },
      },
    });
    h.owner.applyStreamEvent("shared", {
      timestamp: stamp,
      epoch: undefined,
      seq: undefined,
      event: { type: "turn_completed", provider: "codex", turnId: "live" },
    });
    expect(h.turns.mock.calls).toEqual([
      ["shared", [{ type: "stream_open", turn: { turnId: "live", startedAt: stamp } }]],
      ["shared", [{ type: "stream_close", turnId: "live" }]],
    ]);
    expect(h.commit.mock.calls.at(-1)?.[2].items.at(-1)).toMatchObject({
      kind: "assistant_message",
      text: "final text",
    });
    expect(h.session().agentStreamHead.has("shared")).toBe(false);
    expect(h.session().agentTimelineCursor.get("shared")?.endSeq).toBe(2);
  });
});
