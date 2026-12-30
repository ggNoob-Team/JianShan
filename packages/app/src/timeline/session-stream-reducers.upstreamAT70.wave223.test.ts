import { describe, expect, it } from "vitest";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import type { AgentStreamEventPayload } from "@getpaseo/protocol/messages";
import type { StreamItem } from "@/types/stream";
import {
  deriveAgentStreamTurnLiveness,
  processAgentStreamEvent,
  processAgentStreamEvents,
  processTimelineResponse,
  type AgentStreamReducerEvent,
  type ProcessTimelineResponseInput,
  type TimelineRewindEvent,
} from "./session-stream-reducers";

type TimelineEntry = ProcessTimelineResponseInput["payload"]["entries"][number];

const epoch = "epoch-1";
const at = (seq: number) => new Date(1_000 + seq);

function assistantEvent(text: string): AgentStreamEventPayload {
  return {
    type: "timeline",
    provider: "codex",
    item: { type: "assistant_message", text },
  };
}

function userEvent(text: string, clientMessageId?: string): AgentStreamEventPayload {
  return {
    type: "timeline",
    provider: "codex",
    turnId: "turn-1",
    item: {
      type: "user_message",
      text,
      ...(clientMessageId ? { clientMessageId } : {}),
    },
  };
}

function toolEvent(callId: string): AgentStreamEventPayload {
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

function todoEvent(): AgentStreamEventPayload {
  return {
    type: "timeline",
    provider: "codex",
    item: {
      type: "todo",
      items: [{ id: "task-1", text: "Recover stream", completed: false, status: "in_progress" }],
    },
  };
}

function event(
  seq: number,
  payload: AgentStreamEventPayload | TimelineRewindEvent,
  eventEpoch = epoch,
): AgentStreamReducerEvent {
  return { event: payload, seq, epoch: eventEpoch, timestamp: at(seq) };
}

function assistantItem(id: string, seq: number, text = id, itemEpoch = epoch): StreamItem {
  return {
    kind: "assistant_message",
    id,
    text,
    timestamp: at(seq),
    timelineCursor: { epoch: itemEpoch, seq, anchorSeq: seq },
  };
}

function entry(seq: number, item: AgentTimelineItem): TimelineEntry {
  return {
    provider: "codex",
    item,
    timestamp: at(seq).toISOString(),
    seqStart: seq,
    seqEnd: seq,
    sourceSeqRanges: [{ startSeq: seq, endSeq: seq }],
    collapsed: [],
    turnId: "turn-1",
  };
}

function response(
  entries: TimelineEntry[],
  patch: Partial<ProcessTimelineResponseInput["payload"]> = {},
): ProcessTimelineResponseInput {
  const first = entries[0];
  const last = entries.at(-1);
  return {
    currentTail: [],
    currentHead: [],
    currentCursor: undefined,
    isInitializing: false,
    hasActiveInitDeferred: false,
    initRequestDirection: "tail",
    sendingClientMessageIds: [],
    payload: {
      agentId: "agent-1",
      direction: "after",
      projection: "projected",
      reset: false,
      epoch,
      window: {
        minSeq: first?.seqStart ?? 0,
        maxSeq: last?.seqEnd ?? 0,
        nextSeq: (last?.seqEnd ?? 0) + 1,
      },
      startCursor: first ? { seq: first.seqStart } : null,
      endCursor: last ? { seq: last.seqEnd } : null,
      entries,
      error: null,
      hasNewer: false,
      hasOlder: false,
      ...patch,
    },
  };
}

describe("session stream reducers upstream Wave223 behavior", () => {
  it("applies a rewind once, drops replayed rewind rows, and requests recovery for a gap", () => {
    const tail = [assistantItem("retired-tail", 5), assistantItem("kept-tail", 9)];
    const head = [assistantItem("retired-head", 6)];
    const currentCursor = { epoch, startSeq: 1, endSeq: 8 };
    const rewind: TimelineRewindEvent = { type: "rewind", retireFromSeq: 5 };

    const applied = processAgentStreamEvent({
      event: rewind,
      seq: 9,
      epoch,
      currentTail: tail,
      currentHead: head,
      currentCursor,
      hasAuthoritativeBaseline: true,
      timestamp: at(9),
    });
    expect(applied.tail).toEqual([assistantItem("kept-tail", 9)]);
    expect(applied.head).toEqual([]);
    expect(applied.cursor).toEqual({ epoch, startSeq: 1, endSeq: 9 });
    expect(applied.cursorChanged).toBe(true);

    const replay = processAgentStreamEvent({
      event: rewind,
      seq: 9,
      epoch,
      currentTail: applied.tail,
      currentHead: applied.head,
      currentCursor: applied.cursor ?? undefined,
      hasAuthoritativeBaseline: true,
      timestamp: at(9),
    });
    expect(replay.tail).toBe(applied.tail);
    expect(replay.head).toBe(applied.head);
    expect(replay.cursorChanged).toBe(false);
    expect(replay.sideEffects).toEqual([]);

    const gap = processAgentStreamEvent({
      event: rewind,
      seq: 11,
      epoch,
      currentTail: applied.tail,
      currentHead: applied.head,
      currentCursor: applied.cursor ?? undefined,
      hasAuthoritativeBaseline: true,
      timestamp: at(11),
    });
    expect(gap.tail).toBe(applied.tail);
    expect(gap.sideEffects).toEqual([{ type: "catch_up", cursor: { epoch, endSeq: 9 } }]);
  });

  it("keeps an unhydrated overlay ordered while detached snapshots remain unchanged", () => {
    const overlay = processAgentStreamEvents({
      currentTail: [],
      currentHead: [],
      currentCursor: undefined,
      hasAuthoritativeBaseline: false,
      events: [event(1, userEvent("draft", "client-1")), event(2, assistantEvent("reply"))],
    });
    expect(overlay.tail).toEqual([]);
    expect(overlay.head).toMatchObject([
      { kind: "user_message", clientMessageId: "client-1", text: "draft" },
      { kind: "assistant_message", text: "reply" },
    ]);
    expect(overlay.cursor).toBeNull();
    expect(overlay.sideEffects).toEqual([]);

    const tail = [assistantItem("detached-tail", 4)];
    const head = [assistantItem("detached-head", 5)];
    const detached = processAgentStreamEvents({
      currentTail: tail,
      currentHead: head,
      currentCursor: { epoch, startSeq: 1, endSeq: 5 },
      hasAuthoritativeBaseline: true,
      isDetached: true,
      events: [event(6, assistantEvent("ignored"))],
    });
    expect(detached.tail).toBe(tail);
    expect(detached.head).toBe(head);
    expect(detached.cursor).toEqual({ epoch, startSeq: 1, endSeq: 5 });
    expect(detached.changedTail).toBe(false);
    expect(detached.changedHead).toBe(false);
  });

  it("retains the latest task snapshot while replaying a mixed event batch", () => {
    const result = processAgentStreamEvents({
      currentTail: [],
      currentHead: [],
      currentCursor: { epoch, startSeq: 1, endSeq: 0 },
      hasAuthoritativeBaseline: true,
      events: [event(1, todoEvent()), event(2, toolEvent("tool-2"))],
    });

    expect(result.taskSnapshot).toEqual([
      { id: "task-1", text: "Recover stream", completed: false, status: "in_progress" },
    ]);
    expect(result.cursor).toEqual({ epoch, startSeq: 1, endSeq: 2 });
    expect(result.tail).toMatchObject([
      { kind: "todo_list", items: [{ id: "task-1", text: "Recover stream" }] },
      { kind: "tool_call", payload: { data: { callId: "tool-2" } } },
    ]);
    expect(result.sideEffects).toEqual([]);
  });

  it("derives prompt-open and terminal transitions from replayed lifecycle events", () => {
    const transitions = deriveAgentStreamTurnLiveness([
      event(1, userEvent("start", "client-1")),
      event(2, {
        type: "turn_completed",
        provider: "codex",
        turnId: "turn-1",
        nextTurnPending: true,
      }),
      event(3, { type: "turn_failed", provider: "codex", turnId: "turn-2", error: "failed" }),
      event(4, { type: "turn_canceled", provider: "codex", turnId: "turn-3", reason: "cancelled" }),
    ]);

    expect(transitions).toEqual([
      { type: "stream_open", turn: { turnId: "turn-1", startedAt: at(1) }, fromPrompt: true },
      { type: "stream_close", turnId: "turn-1", nextTurnPending: true },
      { type: "stream_close", turnId: "turn-2" },
      { type: "stream_close", turnId: "turn-3" },
    ]);
  });

  it("replaces a tail snapshot across epochs but discards an exact replay", () => {
    const oldTail = [assistantItem("old", 2, "old", "epoch-old")];
    const replacement = processTimelineResponse({
      ...response([entry(1, { type: "assistant_message", text: "fresh" })], {
        direction: "tail",
        epoch: "epoch-new",
        reset: false,
      }),
      currentTail: oldTail,
      currentCursor: { epoch: "epoch-old", startSeq: 1, endSeq: 2 },
    });
    expect(replacement.commit).toBe("apply");
    expect(replacement.tail).toMatchObject([{ kind: "assistant_message", text: "fresh" }]);
    expect(replacement.cursor).toEqual({ epoch: "epoch-new", startSeq: 1, endSeq: 1 });

    const known = [assistantItem("known", 5)];
    const replay = processTimelineResponse({
      ...response([entry(5, { type: "assistant_message", text: "replayed" })], {
        direction: "tail",
        window: { minSeq: 1, maxSeq: 5, nextSeq: 6 },
      }),
      currentTail: known,
      currentCursor: { epoch, startSeq: 1, endSeq: 5 },
    });
    expect(replay.commit).toBe("discard");
    expect(replay.tail).toBe(known);
    expect(replay.cursor).toEqual({ epoch, startSeq: 1, endSeq: 5 });
    expect(replay.cursorChanged).toBe(false);
    expect(replay.sideEffects).toEqual([{ type: "flush_pending_updates" }]);
  });

  it("acknowledges a canonical prompt while removing its live duplicate from the head", () => {
    const localPrompt: StreamItem = {
      kind: "user_message",
      id: "client-1",
      clientMessageId: "client-1",
      text: "local prompt",
      timestamp: at(0),
    };
    const liveReply = assistantItem("live-reply", 2, "live reply");
    const result = processTimelineResponse({
      ...response([
        entry(1, {
          type: "user_message",
          text: "server prompt",
          clientMessageId: "client-1",
          messageId: "server-1",
        }),
      ]),
      currentTail: [localPrompt],
      currentHead: [liveReply],
      currentCursor: { epoch, startSeq: 1, endSeq: 0 },
      sendingClientMessageIds: ["client-1"],
    });

    expect(result.acknowledgedClientMessageIds).toEqual(["client-1"]);
    expect(result.tail).toHaveLength(2);
    expect(result.tail[0]).toMatchObject({
      kind: "user_message",
      id: "client-1",
      messageId: "server-1",
    });
    expect(result.tail[1]).toBe(liveReply);
    expect(result.head).toEqual([]);
  });

  it("accepts only contiguous after-pages and emits one recovery request for a gap", () => {
    const known = [assistantItem("known", 4)];
    const gap = processTimelineResponse({
      ...response([entry(6, { type: "assistant_message", text: "too far" })], {
        direction: "after",
        window: { minSeq: 1, maxSeq: 6, nextSeq: 7 },
      }),
      currentTail: known,
      currentCursor: { epoch, startSeq: 1, endSeq: 4 },
    });
    expect(gap.tail).toBe(known);
    expect(gap.cursor).toEqual({ epoch, startSeq: 1, endSeq: 4 });
    expect(gap.sideEffects).toEqual([
      { type: "catch_up", cursor: { epoch, endSeq: 4 } },
      { type: "flush_pending_updates" },
    ]);

    const recovered = processTimelineResponse({
      ...response([entry(5, { type: "assistant_message", text: "next" })], {
        direction: "after",
        window: { minSeq: 1, maxSeq: 5, nextSeq: 6 },
      }),
      currentTail: known,
      currentCursor: { epoch, startSeq: 1, endSeq: 4 },
    });
    expect(recovered.tail).toMatchObject([
      {
        kind: "assistant_message",
        text: "knownnext",
        timelineCursor: { epoch, seq: 5, anchorSeq: 4 },
      },
    ]);
    expect(recovered.cursor).toEqual({ epoch, startSeq: 1, endSeq: 5 });
    expect(recovered.sideEffects).toEqual([{ type: "flush_pending_updates" }]);
  });
});
