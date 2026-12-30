import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentStreamEventPayload } from "@getpaseo/protocol/messages";
import { useSessionStore } from "@/stores/session-store";
import {
  createSessionAgentStreamReducerQueue,
  processAgentStreamEvents,
  type AgentStreamReducerEvent,
} from "./session-stream-reducers";

const epoch = "epoch-1";
const agentId = "agent-shared";
const firstServerId = "server-first";
const secondServerId = "server-second";

function toolCall(callId: string): AgentStreamEventPayload {
  return {
    type: "timeline",
    provider: "codex",
    turnId: "turn-1",
    item: {
      type: "tool_call",
      callId,
      name: "Read",
      status: "completed",
      error: null,
      detail: { type: "read", filePath: `/${callId}.ts` },
    },
  };
}

function streamEvent(seq: number, callId: string, eventEpoch = epoch): AgentStreamReducerEvent {
  return {
    event: toolCall(callId),
    seq,
    epoch: eventEpoch,
    timestamp: new Date(1_000 + seq),
  };
}

function initializeSyncedSession(serverId: string): void {
  const store = useSessionStore.getState();
  store.initializeSession(serverId, null);
  store.applyAgentTimelineResponseState(serverId, agentId, {
    items: [],
    head: [],
    range: null,
    older: "none",
    newer: false,
    synchronized: true,
    acknowledgedClientMessageIds: [],
  });
}

describe("session stream reducers upstream behavior", () => {
  beforeEach(() => {
    initializeSyncedSession(firstServerId);
    initializeSyncedSession(secondServerId);
  });

  afterEach(() => {
    const store = useSessionStore.getState();
    store.clearSession(firstServerId);
    store.clearSession(secondServerId);
  });

  it("recovers an out-of-order burst, drops its duplicate, and finishes contiguous", () => {
    const result = processAgentStreamEvents({
      currentTail: [],
      currentHead: [],
      currentCursor: { epoch, startSeq: 1, endSeq: 10 },
      hasAuthoritativeBaseline: true,
      events: [
        streamEvent(12, "gap-before-recovery"),
        streamEvent(11, "recovered"),
        streamEvent(11, "duplicate-recovered"),
        streamEvent(12, "gap-after-recovery"),
      ],
    });

    expect(result.sideEffects).toEqual([{ type: "catch_up", cursor: { epoch, endSeq: 10 } }]);
    expect(result.tail).toMatchObject([
      { kind: "tool_call", payload: { data: { callId: "recovered" } } },
      { kind: "tool_call", payload: { data: { callId: "gap-after-recovery" } } },
    ]);
    expect(result.head).toEqual([]);
    expect(result.cursor).toEqual({ epoch, startSeq: 1, endSeq: 12 });
    expect(result.cursorChanged).toBe(true);
  });

  it("keeps a missing sequence pending until the next contiguous event arrives", () => {
    const baseline = processAgentStreamEvents({
      currentTail: [],
      currentHead: [],
      currentCursor: { epoch, startSeq: 1, endSeq: 9 },
      hasAuthoritativeBaseline: true,
      events: [streamEvent(10, "known")],
    });

    const gap = processAgentStreamEvents({
      currentTail: baseline.tail,
      currentHead: baseline.head,
      currentCursor: baseline.cursor ?? undefined,
      hasAuthoritativeBaseline: true,
      events: [streamEvent(12, "skipped")],
    });

    expect(gap.tail).toBe(baseline.tail);
    expect(gap.cursor).toEqual({ epoch, startSeq: 1, endSeq: 10 });
    expect(gap.sideEffects).toEqual([{ type: "catch_up", cursor: { epoch, endSeq: 10 } }]);

    const recovered = processAgentStreamEvents({
      currentTail: baseline.tail,
      currentHead: gap.head,
      currentCursor: gap.cursor ?? undefined,
      hasAuthoritativeBaseline: true,
      events: [streamEvent(11, "next")],
    });

    expect(recovered.tail).toMatchObject([
      { payload: { data: { callId: "known" } } },
      { payload: { data: { callId: "next" } } },
    ]);
    expect(recovered.cursor).toEqual({ epoch, startSeq: 1, endSeq: 11 });
    expect(recovered.sideEffects).toEqual([]);
  });

  it("keeps identical agent IDs isolated between session reducer queues", () => {
    const firstQueue = createSessionAgentStreamReducerQueue({
      serverId: firstServerId,
      setAgentStreamState: useSessionStore.getState().setAgentStreamState,
      setAgentTimelineCursor: useSessionStore.getState().setAgentTimelineCursor,
      recoverTimelineGap: () => undefined,
    });
    const secondQueue = createSessionAgentStreamReducerQueue({
      serverId: secondServerId,
      setAgentStreamState: useSessionStore.getState().setAgentStreamState,
      setAgentTimelineCursor: useSessionStore.getState().setAgentTimelineCursor,
      recoverTimelineGap: () => undefined,
    });

    firstQueue.enqueue(agentId, streamEvent(1, "first-session"));
    secondQueue.enqueue(agentId, streamEvent(1, "second-session"));
    firstQueue.flushAgent(agentId);
    secondQueue.flushAgent(agentId);

    const firstSession = useSessionStore.getState().getSession(firstServerId);
    const secondSession = useSessionStore.getState().getSession(secondServerId);
    expect(firstSession?.agentStreamTail.get(agentId)).toMatchObject([
      { payload: { data: { callId: "first-session" } } },
    ]);
    expect(secondSession?.agentStreamTail.get(agentId)).toMatchObject([
      { payload: { data: { callId: "second-session" } } },
    ]);
    expect(firstSession?.agentStreamTail.get(agentId)).not.toMatchObject([
      { payload: { data: { callId: "second-session" } } },
    ]);
    expect(secondSession?.agentStreamTail.get(agentId)).not.toMatchObject([
      { payload: { data: { callId: "first-session" } } },
    ]);
    expect(firstSession?.agentTimelineCursor.get(agentId)).toEqual({
      epoch,
      startSeq: 1,
      endSeq: 1,
    });
    expect(secondSession?.agentTimelineCursor.get(agentId)).toEqual({
      epoch,
      startSeq: 1,
      endSeq: 1,
    });

    firstQueue.dispose();
    secondQueue.dispose();
  });
});
