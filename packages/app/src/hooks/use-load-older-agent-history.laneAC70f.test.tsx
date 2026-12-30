/** @vitest-environment jsdom */

import {
  DaemonClient,
  type FetchAgentTimelinePayload,
} from "@getpaseo/client/internal/daemon-client";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToastApi, ToastShowOptions } from "@/components/toast-host";
import { useSessionStore, type AgentTimelineCursorState } from "@/stores/session-store";
import type { StreamItem } from "@/types/stream";
import {
  TIMELINE_OLDER_HISTORY_PAGE_BYTE_BUDGET,
  TIMELINE_OLDER_HISTORY_PAGE_ITEM_LIMIT,
} from "@/timeline/timeline-fetch-policy";

const SERVER_ID = "history-host";
const AGENT_ID = "agent-1";
const EPOCH = "epoch-1";

interface TestPage extends FetchAgentTimelinePayload {
  testItems: StreamItem[];
  testStartSeq: number;
  testEndSeq: number;
}

type TimelineRequest = NonNullable<Parameters<DaemonClient["fetchAgentTimeline"]>[1]>;

interface RuntimeCall {
  serverId: string;
  agentId: string;
  request: TimelineRequest;
}

type RuntimeFetch = (
  serverId: string,
  agentId: string,
  request: TimelineRequest,
) => Promise<FetchAgentTimelinePayload>;

type RuntimeApply = (serverId: string, agentId: string, page: FetchAgentTimelinePayload) => boolean;

const runtime = vi.hoisted(() => ({
  calls: [] as RuntimeCall[],
  applied: [] as FetchAgentTimelinePayload[],
  fetchAgentTimeline: undefined as RuntimeFetch | undefined,
  fetchAgentTimelinePage: undefined as RuntimeFetch | undefined,
  prefetchAgentTimelinePage: undefined as RuntimeFetch | undefined,
  applyAgentTimelinePage: undefined as RuntimeApply | undefined,
}));

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => runtime,
}));

import { useLoadOlderAgentHistory } from "./use-load-older-agent-history";

class OfflineDaemonClient extends DaemonClient {
  constructor() {
    super({
      url: "ws://older-history-test.invalid",
      clientId: "older-history-test-client",
      reconnect: { enabled: false },
    });
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function streamItem(id: string, seq: number): StreamItem {
  return {
    kind: "assistant_message",
    id,
    text: id,
    timestamp: new Date(`2026-12-28T00:00:${String(seq).padStart(2, "0")}.000Z`),
    timelineCursor: { epoch: EPOCH, seq, anchorSeq: seq },
  };
}

function cursor(startSeq: number, endSeq: number): AgentTimelineCursorState {
  return { epoch: EPOCH, startSeq, endSeq };
}

function page(startSeq: number, endSeq: number, hasOlder = true): TestPage {
  return {
    requestId: `request-${startSeq}`,
    agentId: AGENT_ID,
    agent: null,
    direction: "before",
    projection: "projected",
    epoch: EPOCH,
    reset: false,
    staleCursor: false,
    gap: false,
    window: { minSeq: startSeq, maxSeq: endSeq, nextSeq: endSeq + 1 },
    startCursor: { epoch: EPOCH, seq: startSeq },
    endCursor: { epoch: EPOCH, seq: endSeq },
    hasOlder,
    hasNewer: false,
    entries: [],
    error: null,
    testItems: Array.from({ length: endSeq - startSeq + 1 }, (_, index) =>
      streamItem(`item-${startSeq + index}`, startSeq + index),
    ),
    testStartSeq: startSeq,
    testEndSeq: endSeq,
  };
}

function setRuntimeFetch(handler: RuntimeFetch): void {
  const fetch = async (...args: Parameters<RuntimeFetch>) => {
    runtime.calls.push({ serverId: args[0], agentId: args[1], request: args[2] });
    return handler(...args);
  };
  runtime.fetchAgentTimeline = fetch;
  runtime.fetchAgentTimelinePage = fetch;
  runtime.prefetchAgentTimelinePage = fetch;
}

function applyTestPage(
  _serverId: string,
  _agentId: string,
  pagePayload: FetchAgentTimelinePayload,
): boolean {
  runtime.applied.push(pagePayload);
  const testPage = pagePayload as TestPage;
  const session = useSessionStore.getState().sessions[SERVER_ID];
  const timeline = session?.agentStreamTail.get(AGENT_ID) ?? [];
  const currentRange = session?.agentTimelineCursor.get(AGENT_ID);
  if (!currentRange) return false;

  useSessionStore.getState().applyAgentTimelineResponseState(SERVER_ID, AGENT_ID, {
    items: [...testPage.testItems, ...timeline],
    head: [],
    range: cursor(testPage.testStartSeq, currentRange.endSeq),
    older: testPage.hasOlder ? "available" : "none",
    newer: false,
    synchronized: false,
    acknowledgedClientMessageIds: [],
  });
  return true;
}

function resetSession(): void {
  useSessionStore.setState({ sessions: {}, agentLastActivity: new Map() });
  const store = useSessionStore.getState();
  store.initializeSession(SERVER_ID, new OfflineDaemonClient());
  store.updateSessionServerInfo(SERVER_ID, {
    serverId: SERVER_ID,
    hostname: "offline-test-host",
    version: "test",
    features: {
      agentTimelineHistoryPaging: true,
      agentTimelineLazyToolDetails: true,
    },
  });
  store.applyAgentTimelineResponseState(SERVER_ID, AGENT_ID, {
    items: [streamItem("item-10", 10), streamItem("item-11", 11), streamItem("item-12", 12)],
    head: [],
    range: cursor(10, 12),
    older: "available",
    newer: false,
    synchronized: true,
    acknowledgedClientMessageIds: [],
  });
}

function toast(): ToastApi & {
  shown: Array<{ message: unknown; options: ToastShowOptions | undefined }>;
} {
  const shown: Array<{ message: unknown; options: ToastShowOptions | undefined }> = [];
  return {
    shown,
    show: (message, options) => {
      shown.push({ message, options });
      return () => {};
    },
    copied: () => {},
    error: () => {},
  };
}

describe("useLoadOlderAgentHistory behavioral flows", () => {
  beforeEach(() => {
    runtime.calls.length = 0;
    runtime.applied.length = 0;
    runtime.fetchAgentTimeline = undefined;
    runtime.fetchAgentTimelinePage = undefined;
    runtime.prefetchAgentTimelinePage = undefined;
    runtime.applyAgentTimelinePage = applyTestPage;
    resetSession();
  });

  afterEach(() => {
    runtime.calls.length = 0;
    runtime.applied.length = 0;
    runtime.fetchAgentTimeline = undefined;
    runtime.fetchAgentTimelinePage = undefined;
    runtime.prefetchAgentTimelinePage = undefined;
    runtime.applyAgentTimelinePage = undefined;
    useSessionStore.setState({ sessions: {}, agentLastActivity: new Map() });
  });

  it("loads successive older pages in cursor order and prepends each page", async () => {
    setRuntimeFetch(async (_serverId, _agentId, request) => {
      const startSeq = request?.cursor?.seq;
      if (startSeq === 10) return page(8, 9);
      if (startSeq === 8) return page(6, 7, false);
      throw new Error(`unexpected cursor ${String(startSeq)}`);
    });

    const { result } = renderHook(() =>
      useLoadOlderAgentHistory({ serverId: SERVER_ID, agentId: AGENT_ID }),
    );

    act(() => result.current.prefetchOlder());
    await act(async () => {
      expect(await result.current.loadOlder()).toBe(true);
    });
    await waitFor(() => expect(result.current.progressKey).toBe(`${EPOCH}:8`));

    act(() => result.current.prefetchOlder());
    await act(async () => {
      expect(await result.current.loadOlder()).toBe(true);
    });

    const session = useSessionStore.getState().sessions[SERVER_ID];
    expect(runtime.calls).toEqual([
      {
        serverId: SERVER_ID,
        agentId: AGENT_ID,
        request: {
          direction: "before",
          cursor: { epoch: EPOCH, seq: 10 },
          limit: TIMELINE_OLDER_HISTORY_PAGE_ITEM_LIMIT,
          maxBytes: TIMELINE_OLDER_HISTORY_PAGE_BYTE_BUDGET,
          projection: "projected",
          toolDetailMode: "summary",
          timeout: 10_000,
          wholeTurns: true,
        },
      },
      {
        serverId: SERVER_ID,
        agentId: AGENT_ID,
        request: {
          direction: "before",
          cursor: { epoch: EPOCH, seq: 8 },
          limit: TIMELINE_OLDER_HISTORY_PAGE_ITEM_LIMIT,
          maxBytes: TIMELINE_OLDER_HISTORY_PAGE_BYTE_BUDGET,
          projection: "projected",
          toolDetailMode: "summary",
          timeout: 10_000,
          wholeTurns: true,
        },
      },
    ]);
    expect(session?.agentStreamTail.get(AGENT_ID)?.map((item) => item.id)).toEqual([
      "item-6",
      "item-7",
      "item-8",
      "item-9",
      "item-10",
      "item-11",
      "item-12",
    ]);
    expect(session?.agentTimelineCursor.get(AGENT_ID)).toEqual(cursor(6, 12));
    expect(runtime.applied).toHaveLength(2);
    expect(result.current.hasOlder).toBe(false);
  });

  it("keeps one pending older-page load and discards duplicate submissions", async () => {
    const response = deferred<FetchAgentTimelinePayload>();
    setRuntimeFetch(() => response.promise);

    const { result } = renderHook(() =>
      useLoadOlderAgentHistory({ serverId: SERVER_ID, agentId: AGENT_ID }),
    );

    let first!: Promise<boolean>;
    let duplicate!: Promise<boolean>;
    act(() => {
      result.current.prefetchOlder();
      result.current.prefetchOlder();
      first = result.current.loadOlder();
      duplicate = result.current.loadOlder();
    });

    await waitFor(() => expect(result.current.isLoadingOlder).toBe(true));
    expect(await duplicate).toBe(false);
    expect(runtime.calls).toHaveLength(1);

    response.resolve(page(8, 9));
    await act(async () => {
      expect(await first).toBe(true);
    });
    await waitFor(() => expect(result.current.isLoadingOlder).toBe(false));
    expect(runtime.calls).toHaveLength(1);
    expect(runtime.applied).toHaveLength(1);
    expect(
      useSessionStore
        .getState()
        .sessions[SERVER_ID]?.agentStreamTail.get(AGENT_ID)
        ?.map((item) => item.id),
    ).toEqual(["item-8", "item-9", "item-10", "item-11", "item-12"]);
  });

  it("drops a prefetched page when the timeline cursor advances before it resolves", async () => {
    const stale = deferred<FetchAgentTimelinePayload>();
    const current = deferred<FetchAgentTimelinePayload>();
    setRuntimeFetch(async () => (runtime.calls.length === 1 ? stale.promise : current.promise));

    const { result } = renderHook(() =>
      useLoadOlderAgentHistory({ serverId: SERVER_ID, agentId: AGENT_ID }),
    );

    act(() => result.current.prefetchOlder());
    expect(runtime.calls).toHaveLength(1);

    useSessionStore
      .getState()
      .setAgentTimelineCursor(SERVER_ID, new Map([[AGENT_ID, cursor(20, 22)]]));
    await waitFor(() => expect(result.current.progressKey).toBe(`${EPOCH}:20`));

    let load!: Promise<boolean>;
    act(() => {
      load = result.current.loadOlder();
    });
    await waitFor(() => expect(runtime.calls).toHaveLength(2));
    current.resolve(page(18, 19));
    await act(async () => {
      expect(await load).toBe(true);
    });
    stale.resolve(page(8, 9));

    await waitFor(() => expect(result.current.isLoadingOlder).toBe(false));
    const currentCall = runtime.calls[1];
    if (!currentCall) throw new Error("Expected the current timeline request");
    expect(currentCall.request.cursor).toEqual({ epoch: EPOCH, seq: 20 });
    expect(runtime.applied).toHaveLength(0);
    expect(
      useSessionStore.getState().sessions[SERVER_ID]?.agentTimelineCursor.get(AGENT_ID),
    ).toEqual(cursor(20, 22));
    expect(runtime.applied).toHaveLength(0);
  });

  it("reports a failed page and retries successfully with a fresh request", async () => {
    const failure = new Error("offline daemon");
    let attempts = 0;
    setRuntimeFetch(async () => {
      attempts += 1;
      if (attempts === 1) throw failure;
      return page(8, 9);
    });
    const panelToast = toast();
    const { result } = renderHook(() =>
      useLoadOlderAgentHistory({
        serverId: SERVER_ID,
        agentId: AGENT_ID,
        toast: panelToast,
      }),
    );

    await act(async () => {
      expect(await result.current.loadOlder()).toBe(false);
    });
    await waitFor(() => expect(result.current.isLoadingOlder).toBe(false));
    expect(panelToast.shown).toEqual([
      {
        message: "Couldn't load older history",
        options: { durationMs: 2200, testID: "agent-load-older-history-toast" },
      },
    ]);

    await act(async () => {
      expect(await result.current.loadOlder()).toBe(true);
    });
    expect(attempts).toBe(2);
    expect(panelToast.shown).toHaveLength(1);
  });

  it("invalidates an unconsumed prefetch when the hook unmounts", async () => {
    const prefetched = deferred<FetchAgentTimelinePayload>();
    const retry = deferred<FetchAgentTimelinePayload>();
    setRuntimeFetch(async () => (runtime.calls.length === 1 ? prefetched.promise : retry.promise));

    const first = renderHook(() =>
      useLoadOlderAgentHistory({ serverId: SERVER_ID, agentId: AGENT_ID }),
    );
    act(() => first.result.current.prefetchOlder());
    expect(runtime.calls).toHaveLength(1);
    first.unmount();

    const second = renderHook(() =>
      useLoadOlderAgentHistory({ serverId: SERVER_ID, agentId: AGENT_ID }),
    );
    let load!: Promise<boolean>;
    act(() => {
      load = second.result.current.loadOlder();
    });
    await waitFor(() => expect(runtime.calls).toHaveLength(2));
    retry.resolve(page(8, 9));
    await act(async () => {
      expect(await load).toBe(true);
    });
    prefetched.resolve(page(8, 9));

    const retryCall = runtime.calls[1];
    if (!retryCall) throw new Error("Expected the retry timeline request");
    expect(retryCall.request.cursor).toEqual({ epoch: EPOCH, seq: 10 });
    expect(
      useSessionStore.getState().sessions[SERVER_ID]?.agentTimelineCursor.get(AGENT_ID),
    ).toEqual(cursor(10, 12));
    expect(runtime.applied).toHaveLength(0);
  });
});
