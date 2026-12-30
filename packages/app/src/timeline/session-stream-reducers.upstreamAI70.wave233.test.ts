import { describe, expect, it } from "vitest";
import type { AgentStreamEventPayload } from "@getpaseo/protocol/messages";
import type { StreamItem } from "@/types/stream";
import {
  createAgentStreamReducerQueue,
  processAgentStreamEvents,
  processTimelineResponse,
  type AgentStreamReducerEvent,
  type ProcessTimelineResponseInput,
} from "./session-stream-reducers";

type TimelineEntry = ProcessTimelineResponseInput["payload"]["entries"][number];
const epoch = "wave233-epoch";

function assistantEvent(text: string): AgentStreamEventPayload {
  return { type: "timeline", provider: "codex", item: { type: "assistant_message", text } };
}

function userEvent(text: string, clientMessageId: string): AgentStreamEventPayload {
  return {
    type: "timeline",
    provider: "codex",
    turnId: "turn-1",
    item: { type: "user_message", text, clientMessageId },
  };
}

function streamEvent(seq: number, event: AgentStreamEventPayload): AgentStreamReducerEvent {
  return { event, seq, epoch, timestamp: new Date(1_000 + seq) };
}

function entry(seq: number, text: string): TimelineEntry {
  return {
    provider: "codex",
    item: { type: "assistant_message", text },
    timestamp: new Date(1_000 + seq).toISOString(),
    seqStart: seq,
    seqEnd: seq,
    sourceSeqRanges: [{ startSeq: seq, endSeq: seq }],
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
      agentId: "agent-wave233",
      direction: "after",
      projection: "canonical",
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

describe("session stream reducers upstream AI70 Wave233", () => {
  it("replays an overlapping after page without duplicating rows and preserves merged coverage", () => {
    const existing: StreamItem = {
      kind: "assistant_message",
      id: "existing",
      text: "existing",
      timestamp: new Date(1_001),
      timelineCursor: { epoch, seq: 2, anchorSeq: 2 },
    };
    const result = processTimelineResponse({
      ...response([entry(2, "existing"), entry(3, "new")]),
      currentTail: [existing],
      currentCursor: { epoch, startSeq: 1, endSeq: 2 },
      payload: {
        ...response([entry(2, "existing"), entry(3, "new")]).payload,
        direction: "after",
        mergeWindow: true,
        window: { minSeq: 1, maxSeq: 3, nextSeq: 4 },
        startCursor: { seq: 2 },
        endCursor: { seq: 3 },
      },
    });

    expect(result.commit).toBe("apply");
    expect(result.tail.filter((item) => item.kind === "assistant_message")).toHaveLength(1);
    expect(result.cursor).toEqual({
      epoch,
      startSeq: 1,
      endSeq: 3,
      retainedRanges: undefined,
    });
    expect(result.sideEffects).toEqual([{ type: "flush_pending_updates" }]);
  });

  it("reorders a live burst, drops replayed sequence numbers, and requests exactly one catch-up", () => {
    const result = processAgentStreamEvents({
      currentTail: [],
      currentHead: [],
      currentCursor: { epoch, startSeq: 1, endSeq: 4 },
      hasAuthoritativeBaseline: true,
      events: [
        streamEvent(6, assistantEvent("late")),
        streamEvent(5, assistantEvent("missing")),
        streamEvent(5, assistantEvent("replay")),
        streamEvent(7, assistantEvent("next")),
      ],
    });

    expect(result.sideEffects).toEqual([
      { type: "catch_up", cursor: { epoch, endSeq: 4 } },
      { type: "catch_up", cursor: { epoch, endSeq: 5 } },
    ]);
    expect(result.tail).toEqual([]);
    expect(result.cursor).toEqual({ epoch, startSeq: 1, endSeq: 5 });

    const recovered = processAgentStreamEvents({
      currentTail: result.tail,
      currentHead: result.head,
      currentCursor: result.cursor ?? undefined,
      hasAuthoritativeBaseline: true,
      events: [streamEvent(6, assistantEvent("recovered")), streamEvent(7, assistantEvent("next"))],
    });
    expect(recovered.sideEffects).toEqual([]);
    const recoveredItems = [...recovered.tail, ...recovered.head];
    expect(recoveredItems).toHaveLength(1);
    expect(recoveredItems[0]).toMatchObject({
      kind: "assistant_message",
      text: "missingrecoverednext",
    });
    expect(recovered.cursor).toEqual({ epoch, startSeq: 1, endSeq: 7 });
  });

  it("commits delivered queue IDs and prompt acknowledgements while flushing one agent queue", () => {
    const commits: Array<{ agentId: string; events: AgentStreamReducerEvent[] }> = [];
    const sideEffects: Array<{ agentId: string; type: string }> = [];
    const queue = createAgentStreamReducerQueue({
      getSnapshot: () => ({
        currentTail: [],
        currentHead: [],
        currentCursor: { epoch, startSeq: 1, endSeq: 0 },
        hasAuthoritativeBaseline: true,
        isDetached: false,
      }),
      commit: (agentId, result, events) => {
        commits.push({ agentId, events });
        expect(result.acknowledgedClientMessageIds).toEqual([]);
        expect(result.tail).toHaveLength(1);
      },
      handleSideEffects: (agentId, effects) => {
        for (const effect of effects) sideEffects.push({ agentId, type: effect.type });
      },
      scheduleFlush: () => 9,
      cancelFlush: () => undefined,
    });

    queue.enqueue("agent-1", streamEvent(1, userEvent("hello", "client-1")));
    queue.enqueue("agent-1", streamEvent(2, assistantEvent("reply")));
    queue.flushAgent("agent-1");

    expect(commits).toHaveLength(1);
    expect(commits[0]?.agentId).toBe("agent-1");
    expect(commits[0]?.events).toHaveLength(2);
    expect(sideEffects).toEqual([]);
  });

  it("cancels a scheduled flush on dispose and can be reused for a later explicit replay", () => {
    const scheduled: number[] = [];
    const cancelled: number[] = [];
    const commits: number[] = [];
    const queue = createAgentStreamReducerQueue({
      getSnapshot: () => ({
        currentTail: [],
        currentHead: [],
        currentCursor: undefined,
        hasAuthoritativeBaseline: false,
        isDetached: false,
      }),
      commit: (_agentId, _result, events) => commits.push(events.length),
      handleSideEffects: () => undefined,
      scheduleFlush: () => {
        scheduled.push(1);
        return 42;
      },
      cancelFlush: (id) => cancelled.push(id),
    });

    queue.enqueue("agent-1", streamEvent(1, assistantEvent("discarded")));
    queue.dispose();
    expect(scheduled).toEqual([1]);
    expect(cancelled).toEqual([42]);
    expect(commits).toEqual([]);

    queue.enqueue("agent-1", streamEvent(1, assistantEvent("replayed")));
    queue.flush();
    expect(commits).toEqual([1]);
  });
});
