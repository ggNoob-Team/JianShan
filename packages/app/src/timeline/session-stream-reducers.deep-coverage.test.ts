import { describe, expect, it } from "vitest";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import type { AgentStreamEventPayload } from "@getpaseo/protocol/messages";
import {
  createAgentStreamReducerQueue,
  processAgentStreamEvent,
  processAgentStreamEvents,
  type AgentStreamReducerEvent,
  type AgentStreamReducerSnapshot,
} from "./session-stream-reducers";
import type { StreamItem } from "@/types/stream";

const time = new Date("2026-01-01T00:00:00.000Z");

function event(item: AgentTimelineItem): AgentStreamEventPayload {
  return { type: "timeline", provider: "codex", item };
}

function sequenced(
  payload: AgentStreamEventPayload,
  seq: number,
  epoch = "epoch-1",
): AgentStreamReducerEvent {
  return { event: payload, seq, epoch, timestamp: new Date(time.getTime() + seq) };
}

function snapshot(patch: Partial<AgentStreamReducerSnapshot> = {}): AgentStreamReducerSnapshot {
  return {
    currentTail: [],
    currentHead: [],
    currentCursor: undefined,
    hasAuthoritativeBaseline: true,
    ...patch,
  };
}

describe("session stream reducer deep coverage", () => {
  it("does nothing for detached streams and preserves the existing cursor", () => {
    const tail: StreamItem[] = [
      { kind: "assistant_message", id: "tail", text: "old", timestamp: time },
    ];
    const result = processAgentStreamEvents({
      ...snapshot({
        currentTail: tail,
        currentCursor: { epoch: "epoch-1", startSeq: 1, endSeq: 4 },
      }),
      events: [sequenced(event({ type: "assistant_message", text: "ignored" }), 5)],
      isDetached: true,
    });
    expect(result).toEqual({
      tail,
      head: [],
      changedTail: false,
      changedHead: false,
      cursor: { epoch: "epoch-1", startSeq: 1, endSeq: 4 },
      cursorChanged: false,
      acknowledgedClientMessageIds: [],
      sideEffects: [],
    });
  });

  it("initializes an authoritative cursor and emits a todo snapshot", () => {
    const items = [{ text: "write tests", completed: false }];
    const result = processAgentStreamEvent({
      ...snapshot(),
      event: event({ type: "todo", items }),
      seq: 1,
      epoch: "epoch-1",
      timestamp: time,
    });
    expect(result.cursor).toEqual({ epoch: "epoch-1", startSeq: 1, endSeq: 1 });
    expect(result.cursorChanged).toBe(true);
    expect(result.taskSnapshot).toEqual(items);
    expect(result.tail).toMatchObject([{ kind: "todo_list", items }]);
  });

  it("drops a stale event, requests catch-up for a gap, and accepts the missing sequence", () => {
    const currentCursor = { epoch: "epoch-1", startSeq: 1, endSeq: 3 };
    const stale = processAgentStreamEvent({
      ...snapshot({ currentCursor }),
      event: event({ type: "assistant_message", text: "stale" }),
      seq: 3,
      epoch: "epoch-1",
      timestamp: time,
    });
    expect(stale.changedTail).toBe(false);
    expect(stale.changedHead).toBe(false);
    expect(stale.sideEffects).toEqual([]);

    const gap = processAgentStreamEvent({
      ...snapshot({ currentCursor }),
      event: event({ type: "assistant_message", text: "gap" }),
      seq: 5,
      epoch: "epoch-1",
      timestamp: time,
    });
    expect(gap.sideEffects).toEqual([
      { type: "catch_up", cursor: { epoch: "epoch-1", endSeq: 3 } },
    ]);
    expect(gap.head).toEqual([]);

    const accepted = processAgentStreamEvent({
      ...snapshot({ currentCursor }),
      event: event({ type: "assistant_message", text: "next" }),
      seq: 4,
      epoch: "epoch-1",
      timestamp: time,
    });
    expect(accepted.cursor).toEqual({ epoch: "epoch-1", startSeq: 1, endSeq: 4 });
    expect(accepted.head).toMatchObject([{ kind: "assistant_message", text: "next" }]);
  });

  it("resets live lanes when sequence one starts a new epoch", () => {
    const oldTail: StreamItem[] = [
      { kind: "assistant_message", id: "old", text: "old", timestamp: time },
    ];
    const oldHead: StreamItem[] = [
      { kind: "thought", id: "thinking", text: "old thought", status: "loading", timestamp: time },
    ];
    const result = processAgentStreamEvent({
      ...snapshot({
        currentTail: oldTail,
        currentHead: oldHead,
        currentCursor: { epoch: "old", startSeq: 1, endSeq: 20 },
      }),
      event: event({ type: "assistant_message", text: "fresh" }),
      seq: 1,
      epoch: "new",
      timestamp: time,
    });
    expect(result.tail).toEqual([]);
    expect(result.head).toMatchObject([{ kind: "assistant_message", text: "fresh" }]);
    expect(result.cursor).toEqual({ epoch: "new", startSeq: 1, endSeq: 1 });
  });

  it("keeps pre-baseline live output in the head overlay and inserts prompts into that overlay", () => {
    const assistant = processAgentStreamEvent({
      ...snapshot({ hasAuthoritativeBaseline: false }),
      event: event({ type: "assistant_message", text: "live" }),
      seq: undefined,
      epoch: undefined,
      timestamp: time,
    });
    expect(assistant.tail).toEqual([]);
    expect(assistant.head).toMatchObject([{ kind: "assistant_message", text: "live" }]);

    const prompt = processAgentStreamEvent({
      ...snapshot({ currentHead: assistant.head, hasAuthoritativeBaseline: false }),
      event: event({ type: "user_message", text: "follow up", clientMessageId: "client-1" }),
      seq: undefined,
      epoch: undefined,
      timestamp: time,
    });
    expect(prompt.head).toMatchObject([
      { kind: "assistant_message", text: "live" },
      { kind: "user_message", clientMessageId: "client-1", text: "follow up" },
    ]);
    expect(prompt.acknowledgedClientMessageIds).toEqual([]);
  });

  it("coalesces queued events per agent and handles explicit and scheduled flushes", () => {
    let nextScheduleId = 1;
    const callbacks = new Map<number, () => void>();
    const commits: Array<{ agentId: string; events: AgentStreamReducerEvent[] }> = [];
    const sideEffects: Array<{ agentId: string; count: number }> = [];
    const queue = createAgentStreamReducerQueue({
      getSnapshot: () => snapshot(),
      commit: (agentId, result, events) => {
        commits.push({ agentId, events });
        expect(result.head).toHaveLength(1);
      },
      handleSideEffects: (agentId, effects) => sideEffects.push({ agentId, count: effects.length }),
      scheduleFlush: (callback) => {
        const id = nextScheduleId++;
        callbacks.set(id, callback);
        return id;
      },
      cancelFlush: (id) => callbacks.delete(id),
    });
    queue.enqueue("agent-a", sequenced(event({ type: "assistant_message", text: "a" }), 1));
    queue.enqueue("agent-a", sequenced(event({ type: "assistant_message", text: "b" }), 2));
    expect(commits).toEqual([]);
    queue.flushAgent("agent-a");
    expect(commits).toHaveLength(1);
    expect(commits[0]?.events).toHaveLength(2);
    expect(sideEffects).toEqual([]);
    callbacks.values().next().value?.();
    queue.dispose({ flush: true });
  });
});
