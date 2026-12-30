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

function assistantEvent(text: string, messageId?: string): AgentStreamEventPayload {
  return {
    type: "timeline",
    provider: "codex",
    item: { type: "assistant_message", text, ...(messageId ? { messageId } : {}) },
  } satisfies AgentStreamEventPayload;
}

function baseResponse(
  entries: TimelineEntry[],
  patch: Partial<ProcessTimelineResponseInput["payload"]> = {},
): ProcessTimelineResponseInput {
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
      projection: "canonical",
      reset: false,
      epoch: "epoch-1",
      window: {
        minSeq: 1,
        maxSeq: entries.at(-1)?.seqEnd ?? 0,
        nextSeq: (entries.at(-1)?.seqEnd ?? 0) + 1,
      },
      startCursor: entries[0] ? { seq: entries[0].seqStart } : null,
      endCursor: entries.at(-1) ? { seq: entries.at(-1)!.seqEnd } : null,
      entries,
      error: null,
      hasNewer: false,
      hasOlder: false,
      ...patch,
    },
  };
}

function streamEvent(seq: number, event: AgentStreamEventPayload): AgentStreamReducerEvent {
  return { event, seq, epoch: "epoch-1", timestamp: new Date(1000 + seq) };
}

function assistant(text: string, id: string): StreamItem {
  return { kind: "assistant_message", id, text, timestamp: new Date(1000) };
}

describe("session stream reducer state flows", () => {
  it("requests catch-up for a gap, then accepts the missing sequence without replacing newer state", () => {
    const currentTail = [assistant("known", "known")];
    const first = processAgentStreamEvents({
      currentTail,
      currentHead: [],
      currentCursor: { epoch: "epoch-1", startSeq: 1, endSeq: 10 },
      hasAuthoritativeBaseline: true,
      events: [streamEvent(12, assistantEvent("skipped"))],
    });
    expect(first.tail).toBe(currentTail);
    expect(first.sideEffects).toEqual([
      { type: "catch_up", cursor: { epoch: "epoch-1", endSeq: 10 } },
    ]);
    expect(first.cursor).toEqual({ epoch: "epoch-1", startSeq: 1, endSeq: 10 });

    const recovered = processAgentStreamEvents({
      currentTail,
      currentHead: [],
      currentCursor: { epoch: "epoch-1", startSeq: 1, endSeq: 10 },
      hasAuthoritativeBaseline: true,
      events: [streamEvent(11, assistantEvent("next"))],
    });
    expect(recovered.head.map((item) => item.kind)).toEqual(["assistant_message"]);
    expect(recovered.cursor).toEqual({ epoch: "epoch-1", startSeq: 1, endSeq: 11 });
    expect(recovered.sideEffects).toEqual([]);
  });

  it("resets live lanes when a new epoch starts at sequence one", () => {
    const result = processAgentStreamEvents({
      currentTail: [assistant("old", "old")],
      currentHead: [assistant("partial", "partial")],
      currentCursor: { epoch: "epoch-old", startSeq: 1, endSeq: 44 },
      hasAuthoritativeBaseline: true,
      events: [
        {
          event: assistantEvent("fresh"),
          seq: 1,
          epoch: "epoch-new",
          timestamp: new Date(2000),
        },
      ],
    });
    expect(result.tail).toEqual([]);
    expect(result.head).toHaveLength(1);
    expect(result.head[0]).toMatchObject({ kind: "assistant_message", text: "fresh" });
    expect(result.cursor).toEqual({ epoch: "epoch-new", startSeq: 1, endSeq: 1 });
  });

  it("rejects an initializing timeline request while preserving its lanes and exposes the error", () => {
    const tail = [assistant("before error", "before")];
    const head = [assistant("live", "live")];
    const result = processTimelineResponse({
      ...baseResponse([], { direction: "tail", error: "timeline unavailable" }),
      currentTail: tail,
      currentHead: head,
      currentCursor: { epoch: "epoch-1", startSeq: 1, endSeq: 2 },
      isInitializing: true,
      hasActiveInitDeferred: true,
    });
    expect(result.commit).toBe("apply");
    expect(result.tail).toBe(tail);
    expect(result.head).toBe(head);
    expect(result.cursor).toEqual({ epoch: "epoch-1", startSeq: 1, endSeq: 2 });
    expect(result.initResolution).toBe("reject");
    expect(result.clearInitializing).toBe(true);
    expect(result.error).toBe("timeline unavailable");
  });

  it("flushes queued events per agent and delivers side effects once per committed batch", () => {
    let nextScheduleId = 1;
    const scheduled = new Map<number, () => void>();
    const commits: Array<{
      agentId: string;
      result: ReturnType<typeof processAgentStreamEvents>;
      events: AgentStreamReducerEvent[];
    }> = [];
    const effects: Array<{ agentId: string; type: string }> = [];
    const queue = createAgentStreamReducerQueue({
      getSnapshot: () => ({
        currentTail: [],
        currentHead: [],
        currentCursor: { epoch: "epoch-1", startSeq: 1, endSeq: 1 },
        hasAuthoritativeBaseline: true,
      }),
      commit: (agentId, result, events) => commits.push({ agentId, result, events }),
      handleSideEffects: (agentId, sideEffects) => {
        for (const effect of sideEffects) effects.push({ agentId, type: effect.type });
      },
      scheduleFlush: (callback) => {
        const id = nextScheduleId;
        nextScheduleId += 1;
        scheduled.set(id, callback);
        return id;
      },
      cancelFlush: (id) => {
        scheduled.delete(id);
      },
    });

    queue.enqueue("agent-1", streamEvent(2, assistantEvent("a")));
    queue.enqueue("agent-1", streamEvent(4, assistantEvent("gap")));
    queue.enqueue("agent-2", streamEvent(2, assistantEvent("other")));
    queue.flushAgent("agent-1");

    expect(commits).toHaveLength(1);
    expect(commits[0]?.agentId).toBe("agent-1");
    expect(commits[0]?.events).toHaveLength(2);
    expect(effects).toEqual([{ agentId: "agent-1", type: "catch_up" }]);

    queue.flush();
    expect(commits).toHaveLength(2);
    expect(commits[1]?.agentId).toBe("agent-2");
    expect(scheduled).toEqual(new Map());
  });
});
