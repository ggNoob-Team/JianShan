import { describe, expect, it } from "vitest";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import type { AgentStreamEventPayload } from "@getpaseo/protocol/messages";
import {
  processAgentStreamEvents,
  processTimelineResponse,
  type ProcessTimelineResponseInput,
} from "./session-stream-reducers";
import type { StreamItem } from "@/types/stream";

const timestamp = new Date("2026-12-28T00:00:00.000Z");
type TimelineEntry = ProcessTimelineResponseInput["payload"]["entries"][number];

function timeline(item: AgentTimelineItem): AgentStreamEventPayload {
  return { type: "timeline", provider: "codex", item };
}

function entry(seq: number, item: AgentTimelineItem): TimelineEntry {
  return {
    seqStart: seq,
    seqEnd: seq,
    provider: "codex",
    item,
    timestamp: timestamp.toISOString(),
  };
}

function response(
  entries: TimelineEntry[],
  patch: Partial<ProcessTimelineResponseInput["payload"]> = {},
): ProcessTimelineResponseInput {
  const last = entries.at(-1);
  return {
    currentTail: [],
    currentHead: [],
    currentCursor: undefined,
    isInitializing: false,
    hasActiveInitDeferred: false,
    initRequestDirection: "after",
    sendingClientMessageIds: [],
    payload: {
      agentId: "agent-1",
      direction: "after",
      projection: "canonical",
      reset: false,
      epoch: "epoch-1",
      window: {
        minSeq: entries[0]?.seqStart ?? 0,
        maxSeq: last?.seqEnd ?? 0,
        nextSeq: (last?.seqEnd ?? 0) + 1,
      },
      startCursor: entries[0] ? { seq: entries[0].seqStart } : null,
      endCursor: last ? { seq: last.seqEnd } : null,
      entries,
      error: null,
      hasNewer: false,
      hasOlder: false,
      ...patch,
    },
  };
}

function assistantRows(tail: StreamItem[], head: StreamItem[]): string[] {
  return [...tail, ...head]
    .filter(
      (item): item is Extract<StreamItem, { kind: "assistant_message" }> =>
        item.kind === "assistant_message",
    )
    .map((item) => item.text);
}

describe("session stream reducer lane D workflows", () => {
  it("keeps a fragmented live response ordered around an out-of-order gap", () => {
    const first = processAgentStreamEvents({
      currentTail: [],
      currentHead: [],
      currentCursor: undefined,
      hasAuthoritativeBaseline: true,
      events: [
        {
          event: timeline({ type: "assistant_message", text: "part-1" }),
          seq: 1,
          epoch: "epoch-1",
          timestamp,
        },
        {
          event: timeline({ type: "assistant_message", text: "skipped" }),
          seq: 3,
          epoch: "epoch-1",
          timestamp,
        },
        {
          event: timeline({ type: "assistant_message", text: "part-2" }),
          seq: 2,
          epoch: "epoch-1",
          timestamp,
        },
      ],
    });

    expect(first.cursor).toEqual({ epoch: "epoch-1", startSeq: 1, endSeq: 2 });
    expect(first.cursorChanged).toBe(true);
    expect(first.sideEffects).toEqual([
      { type: "catch_up", cursor: { epoch: "epoch-1", endSeq: 1 } },
    ]);
    expect(assistantRows(first.tail, first.head)).toEqual(["part-1part-2"]);

    const recovered = processTimelineResponse({
      ...response([entry(3, { type: "assistant_message", text: "recovered" })]),
      currentTail: first.tail,
      currentHead: first.head,
      currentCursor: first.cursor ?? undefined,
    });
    expect(recovered.commit).toBe("apply");
    expect(recovered.cursor).toEqual({ epoch: "epoch-1", startSeq: 1, endSeq: 3 });
    expect(assistantRows(recovered.tail, recovered.head)).toEqual(["part-1part-2recovered"]);
  });

  it("reconciles a submitted prompt during catch-up and acknowledges only the matching client id", () => {
    const submitted: StreamItem = {
      kind: "user_message",
      id: "client-1",
      clientMessageId: "client-1",
      text: "ship it",
      timestamp,
    };
    const promptResponse = response([
      entry(7, {
        type: "user_message",
        text: "ship it",
        messageId: "server-message-1",
        clientMessageId: "client-1",
      }),
    ]);
    promptResponse.sendingClientMessageIds = ["client-1", "other-client"];
    const result = processTimelineResponse({
      ...promptResponse,
      currentTail: [],
      currentHead: [submitted],
      currentCursor: { epoch: "epoch-1", startSeq: 1, endSeq: 6 },
    });

    expect(result.acknowledgedClientMessageIds).toEqual(["client-1"]);
    expect(result.head).toEqual([]);
    expect(result.tail).toMatchObject([
      {
        kind: "user_message",
        clientMessageId: "client-1",
        messageId: "server-message-1",
        text: "ship it",
      },
    ]);
  });

  it("rejects a failed catch-up while retaining both live lanes and exposing recovery state", () => {
    const tail: StreamItem[] = [
      { kind: "assistant_message", id: "tail", text: "committed", timestamp },
    ];
    const head: StreamItem[] = [
      { kind: "thought", id: "head", text: "thinking", status: "loading", timestamp },
    ];
    const result = processTimelineResponse({
      ...response([], { direction: "after", error: "daemon refused timeline catch-up" }),
      currentTail: tail,
      currentHead: head,
      currentCursor: { epoch: "epoch-1", startSeq: 1, endSeq: 4 },
      isInitializing: true,
      hasActiveInitDeferred: true,
    });

    expect(result.commit).toBe("apply");
    expect(result.tail).toBe(tail);
    expect(result.head).toBe(head);
    expect(result.cursor).toEqual({ epoch: "epoch-1", startSeq: 1, endSeq: 4 });
    expect(result.initResolution).toBe("reject");
    expect(result.clearInitializing).toBe(true);
    expect(result.error).toBe("daemon refused timeline catch-up");
  });
});
