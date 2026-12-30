import { describe, expect, it } from "vitest";
import type { AgentStreamEventPayload } from "@getpaseo/protocol/messages";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import type { StreamItem } from "@/types/stream";
import {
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

function entry(
  seq: number,
  text: string,
  itemType: "assistant_message" | "user_message" = "assistant_message",
  clientMessageId?: string,
): TimelineEntry {
  const item: AgentTimelineItem =
    itemType === "assistant_message"
      ? { type: itemType, text }
      : { type: itemType, text, ...(clientMessageId ? { clientMessageId } : {}) };
  return {
    seqStart: seq,
    seqEnd: seq,
    provider: "codex",
    item,
    timestamp: new Date(1000 + seq).toISOString(),
  };
}

function response(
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
        minSeq: entries[0]?.seqStart ?? 1,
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

function streamEvent(
  seq: number,
  event: AgentStreamEventPayload,
  epoch = "epoch-1",
): AgentStreamReducerEvent {
  return { event, seq, epoch, timestamp: new Date(1000 + seq) };
}

function assistant(id: string, text: string): StreamItem {
  return { kind: "assistant_message", id, text, timestamp: new Date(1000) };
}

function user(id: string, text: string): StreamItem {
  return { kind: "user_message", id, text, timestamp: new Date(1000) };
}

describe("session stream reducers lane T behavior", () => {
  it("maps canonical user messages onto sending client IDs and acknowledges them once", () => {
    const submitted: StreamItem = {
      kind: "user_message",
      id: "local-1",
      clientMessageId: "client-1",
      text: "hello",
      timestamp: new Date(1000),
    };
    const result = processTimelineResponse({
      ...response([entry(11, "hello", "user_message", "client-1")]),
      currentTail: [submitted],
      currentCursor: { epoch: "epoch-1", startSeq: 1, endSeq: 10 },
      sendingClientMessageIds: ["client-1"],
    });

    expect(result.acknowledgedClientMessageIds).toEqual(["client-1"]);
    expect(result.tail.filter((item) => item.kind === "user_message")).toHaveLength(1);
    expect(result.cursor).toEqual({ epoch: "epoch-1", startSeq: 1, endSeq: 11 });
  });

  it("prepends an older page, keeps the live head, and reports remaining older history", () => {
    const currentTail = [user("seq-5", "five"), assistant("seq-6", "six")];
    const result = processTimelineResponse({
      ...response([entry(3, "three"), entry(4, "four")], {
        direction: "before",
        startCursor: { seq: 3 },
        endCursor: { seq: 4 },
        hasOlder: true,
      }),
      currentTail,
      currentHead: [assistant("live", "live")],
      currentCursor: { epoch: "epoch-1", startSeq: 5, endSeq: 6 },
    });

    expect(result.tail).toMatchObject([
      { kind: "assistant_message", text: "threefour" },
      { kind: "user_message", id: "seq-5", text: "five" },
      { kind: "assistant_message", id: "seq-6", text: "six" },
    ]);
    expect(result.head.map((item) => item.id)).toEqual(["live"]);
    expect(result.cursor).toEqual({ epoch: "epoch-1", startSeq: 3, endSeq: 6 });
    expect(result.older).toBe("available");
  });

  it("discards stale and cross-epoch incremental pages without mutating current lanes", () => {
    const currentTail = [assistant("known", "known")];
    const currentHead = [assistant("live", "live")];
    const currentCursor = { epoch: "epoch-1", startSeq: 1, endSeq: 10 };
    const stale = processTimelineResponse({
      ...response([entry(10, "stale")]),
      currentTail,
      currentHead,
      currentCursor,
    });
    expect(stale.tail).toBe(currentTail);
    expect(stale.head).toBe(currentHead);
    expect(stale.cursor).toEqual(currentCursor);

    const crossEpoch = processTimelineResponse({
      ...response([entry(11, "foreign")], { epoch: "epoch-2" }),
      currentTail,
      currentHead,
      currentCursor,
    });
    expect(crossEpoch.tail).toBe(currentTail);
    expect(crossEpoch.head).toBe(currentHead);
    expect(crossEpoch.cursor).toEqual(currentCursor);
  });

  it("maps a contiguous burst while requesting a catch-up only for the missing sequence", () => {
    const currentTail = [assistant("known", "known")];
    const gap = processAgentStreamEvents({
      currentTail,
      currentHead: [],
      currentCursor: { epoch: "epoch-1", startSeq: 1, endSeq: 4 },
      hasAuthoritativeBaseline: true,
      events: [streamEvent(6, assistantEvent("too far"))],
    });
    expect(gap.tail).toBe(currentTail);
    expect(gap.sideEffects).toEqual([
      { type: "catch_up", cursor: { epoch: "epoch-1", endSeq: 4 } },
    ]);

    const recovered = processAgentStreamEvents({
      currentTail,
      currentHead: [],
      currentCursor: { epoch: "epoch-1", startSeq: 1, endSeq: 4 },
      hasAuthoritativeBaseline: true,
      events: [streamEvent(5, assistantEvent("next"))],
    });
    expect(recovered.head).toMatchObject([{ kind: "assistant_message", text: "knownnext" }]);
    expect(recovered.cursor).toEqual({ epoch: "epoch-1", startSeq: 1, endSeq: 5 });
    expect(recovered.sideEffects).toEqual([]);
  });
});
