import { describe, expect, it, vi } from "vitest";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import type { StreamItem } from "@/types/stream";
import { useSessionStore } from "@/stores/session-store";
import {
  createAgentStreamReducerQueue,
  processAgentStreamEvents,
  processTimelineResponse,
  type AgentStreamReducerEvent,
  type TimelineCursor,
} from "./session-stream-reducers";
import { createTimelineReplica } from "./viewed-timeline-sync";
import type { CachedTimeline } from "@/runtime/replica-cache";

const SERVER_ID = "upstream-timeline-host";
const AGENT_ID = "agent-upstream";

function assistantItem(id: string, text: string, seq: number): StreamItem {
  return {
    kind: "assistant_message",
    id,
    text,
    timestamp: new Date(1_000 + seq),
    timelineCursor: { epoch: "epoch-1", seq, anchorSeq: seq },
  };
}

function streamEvent(text: string, seq: number, messageId: string): AgentStreamReducerEvent {
  return {
    seq,
    epoch: "epoch-1",
    timestamp: new Date(1_000 + seq),
    event: {
      type: "timeline",
      provider: "codex",
      item: { type: "assistant_message", text, messageId } as AgentTimelineItem,
    },
  };
}

function timelinePage(input: {
  entries: Array<{ seqStart: number; seqEnd: number; text: string; messageId: string }>;
  retirements?: Array<{ seq: number; retireFromSeq: number }>;
}) {
  return {
    agentId: AGENT_ID,
    direction: "after" as const,
    projection: "canonical" as const,
    reset: false,
    epoch: "epoch-1",
    window: { minSeq: 1, maxSeq: 12, nextSeq: 13 },
    startCursor: { seq: 1 },
    endCursor: { seq: 12 },
    entries: input.entries.map((entry) => ({
      provider: "codex",
      item: {
        type: "assistant_message",
        text: entry.text,
        messageId: entry.messageId,
      } as AgentTimelineItem,
      timestamp: new Date(2_000 + entry.seqStart).toISOString(),
      seqStart: entry.seqStart,
      seqEnd: entry.seqEnd,
      sourceSeqRanges: [{ startSeq: entry.seqStart, endSeq: entry.seqEnd }],
    })),
    error: null,
    hasNewer: false,
    hasOlder: false,
    retirements: input.retirements,
  };
}

describe("merged timeline upstream AD70 behavior", () => {
  it("applies several rewind retirements before adding the new canonical rows", () => {
    const currentTail = [
      assistantItem("a", "A", 1),
      assistantItem("b", "B", 2),
      assistantItem("c", "C", 3),
    ];
    const result = processTimelineResponse({
      payload: timelinePage({
        entries: [
          { seqStart: 6, seqEnd: 6, text: "D", messageId: "d" },
          { seqStart: 7, seqEnd: 8, text: "E", messageId: "e" },
        ],
        retirements: [
          { seq: 6, retireFromSeq: 2 },
          { seq: 8, retireFromSeq: 3 },
        ],
      }),
      currentTail,
      currentHead: [],
      currentCursor: { epoch: "epoch-1", startSeq: 1, endSeq: 3 },
      isInitializing: false,
      hasActiveInitDeferred: false,
      initRequestDirection: "after",
      sendingClientMessageIds: [],
    });

    expect(result.commit).toBe("apply");
    const visibleItems = result.tail.filter(
      (item): item is Extract<StreamItem, { kind: "assistant_message" }> =>
        item.kind === "assistant_message",
    );
    expect(visibleItems.map((item) => item.text)).toEqual(["A", "D", "E"]);
    expect(result.cursor).toMatchObject({ epoch: "epoch-1", endSeq: 12 });
    expect(result.cursorChanged).toBe(true);
  });

  it("replays a queued multi-message batch once and deduplicates the same message identity", () => {
    const commits: Array<{
      result: ReturnType<typeof processAgentStreamEvents>;
      events: AgentStreamReducerEvent[];
    }> = [];
    const scheduled = new Map<number, () => void>();
    let nextTimer = 1;
    const queue = createAgentStreamReducerQueue({
      getSnapshot: () => ({
        currentTail: [],
        currentHead: [],
        currentCursor: { epoch: "epoch-1", startSeq: 1, endSeq: 1 } satisfies TimelineCursor,
        hasAuthoritativeBaseline: true,
      }),
      commit: (_agentId, result, events) => commits.push({ result, events }),
      handleSideEffects: vi.fn(),
      scheduleFlush: (callback) => {
        const token = nextTimer++;
        scheduled.set(token, callback);
        return token;
      },
      cancelFlush: (token) => scheduled.delete(token),
    });

    const first = streamEvent("queued A", 2, "message-1");
    const duplicate = streamEvent("queued A duplicate", 3, "message-1");
    const second = streamEvent("queued B", 4, "message-2");
    queue.enqueue(AGENT_ID, first);
    queue.enqueue(AGENT_ID, duplicate);
    queue.enqueue(AGENT_ID, second);
    queue.flush();

    expect(commits).toHaveLength(1);
    expect(commits[0]?.events).toHaveLength(3);
    expect(commits[0]?.result.tail).toHaveLength(1);
    const replayed = commits[0]?.result.tail.filter(
      (item): item is Extract<StreamItem, { kind: "assistant_message" }> =>
        item.kind === "assistant_message",
    );
    expect(replayed).toHaveLength(1);
    expect(replayed[0]?.text).toBe("queued Aqueued A duplicate");
    expect(scheduled).toEqual(new Map());
  });

  it("restores a cached replica cursor and forgets it when the viewed agent is released", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    const cached: CachedTimeline = {
      agentId: AGENT_ID,
      items: [assistantItem("cached", "cached reply", 4)],
      range: { epoch: "epoch-1", startSeq: 1, endSeq: 4 },
      hasOlder: true,
    };
    const readTimeline = vi.fn(async () => cached);
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: { readTimeline, commitTimeline: vi.fn() },
      prepareAgent: vi.fn(async () => undefined),
    });

    await replica.prepare(AGENT_ID);
    expect(replica.readCursor(AGENT_ID)).toEqual({ epoch: "epoch-1", endSeq: 4 });
    expect(readTimeline).toHaveBeenCalledWith(SERVER_ID, AGENT_ID);
    replica.release(AGENT_ID);
    expect(replica.readCursor(AGENT_ID)).toBeUndefined();
  });
});
