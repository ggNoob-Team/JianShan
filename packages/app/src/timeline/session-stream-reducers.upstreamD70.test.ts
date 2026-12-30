import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import type { CachedTimeline } from "@/runtime/replica-cache";
import { useSessionStore } from "@/stores/session-store";
import { createUserMessage, type StreamItem } from "@/types/stream";
import {
  createSessionAgentStreamReducerQueue,
  processAgentStreamEvents,
  processTimelineResponse,
  type AgentStreamReducerEvent,
  type TimelineCursor,
} from "./session-stream-reducers";
import {
  createTimelineReplica,
  createViewedTimelineOwner,
  type TimelineResponsePayload,
} from "./viewed-timeline-sync";

const serverId = "session-reducer-upstream-d";
const epoch = "shared-epoch";
const store = useSessionStore.getState();
const at = (seq: number) => new Date(1_000 + seq);
const position = (anchorSeq: number, seq = anchorSeq) => ({ epoch, anchorSeq, seq });

function live(seq: number, item: AgentTimelineItem, turnId = "turn"): AgentStreamReducerEvent {
  return {
    seq,
    epoch,
    timestamp: at(seq),
    event: { type: "timeline", provider: "codex", turnId, item },
  };
}

function reply(text: string): AgentTimelineItem {
  return { type: "assistant_message", messageId: "reply", text };
}

function readFile(callId: string, filePath: string): AgentTimelineItem {
  return {
    type: "tool_call",
    callId,
    name: "Read",
    status: "running",
    error: null,
    detail: { type: "read", filePath },
  };
}

function entry(seq: number, item: AgentTimelineItem): TimelineResponsePayload["entries"][number] {
  return {
    provider: "codex",
    turnId: "turn",
    item,
    timestamp: at(seq).toISOString(),
    seqStart: seq,
    seqEnd: seq,
    sourceSeqRanges: [{ startSeq: seq, endSeq: seq }],
    collapsed: [],
  };
}

function page(
  agentId: string,
  start: number,
  end: number,
  entries: TimelineResponsePayload["entries"],
): TimelineResponsePayload {
  return {
    agentId,
    agent: null,
    requestId: `${agentId}:${start}-${end}`,
    direction: "tail",
    projection: "projected",
    epoch,
    reset: false,
    gap: false,
    staleCursor: false,
    error: null,
    entries,
    window: { minSeq: 1, maxSeq: end, nextSeq: end + 1 },
    startCursor: { epoch, seq: start },
    endCursor: { epoch, seq: end },
    hasOlder: start > 1,
    hasNewer: false,
  };
}

function session() {
  const current = store.getSession(serverId);
  if (!current) throw new Error("Session was released before the stream commit");
  return current;
}

function syncedQueue() {
  for (const id of ["left", "right"]) {
    store.applyAgentTimelineResponseState(serverId, id, {
      items: [],
      head: [],
      range: null,
      older: "none",
      newer: false,
      synchronized: true,
      acknowledgedClientMessageIds: [],
    });
  }
  const commits: string[] = [];
  const gaps: Array<{ agentId: string; epoch: string; endSeq: number }> = [];
  const queue = createSessionAgentStreamReducerQueue({
    serverId,
    setAgentStreamState: store.setAgentStreamState,
    setAgentTimelineCursor: store.setAgentTimelineCursor,
    onCommitted(agentId) {
      commits.push(agentId);
    },
    recoverTimelineGap(agentId, cursor) {
      gaps.push({ agentId, ...cursor });
    },
  });
  return { queue, commits, gaps };
}

describe("session stream delivery across chats", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    store.initializeSession(serverId, null);
  });

  afterEach(() => {
    store.clearSession(serverId);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("attributes queue deliveries to their own chat when a sibling flushes mid-frame", () => {
    const { queue, commits, gaps } = syncedQueue();
    const local = createUserMessage({
      id: "bubble",
      clientMessageId: "local",
      text: "Keep this formatting",
      timestamp: at(0),
    });
    store.beginAgentMessageSubmission(serverId, "left", local);
    try {
      queue.enqueue(
        "left",
        live(1, {
          type: "user_message",
          clientMessageId: "local",
          messageId: "wire",
          text: "server echo",
        }),
      );
      queue.enqueue("right", live(1, reply("Build ")));
      queue.enqueue("left", live(2, reply("Review")));
      queue.enqueue("right", live(2, reply("complete")));
      queue.enqueue(
        "left",
        live(3, {
          type: "tool_call",
          callId: "paseo-agent-message:notice:42",
          name: "agent_finished",
          status: "completed",
          error: null,
          detail: { type: "plain_text", label: "Worker", text: "Done", icon: "bot" },
        }),
      );
      queue.flushAgent("left");
      expect(commits).toEqual(["left"]);
      expect(session().agentStreamTail.get("left")).toMatchObject([
        { ...local, messageId: "wire", turnId: "turn", timelineCursor: position(1) },
        { kind: "assistant_message", text: "Review", timelineCursor: position(2) },
        {
          kind: "tool_call",
          timelineCursor: position(3),
          payload: { data: { name: "agent_finished", status: "completed" } },
        },
      ]);
      expect(session().observedDeliveredQueueIds).toEqual(
        new Map([["left", new Set(["local", "wire", "notice:42"])]]),
      );
      expect(store.rejectAgentMessageSubmission(serverId, "left", "local")).toBe("accepted");
      expect(session().agentStreamTail.get("left")?.[0]?.id).toBe("bubble");
      expect(session().agentStreamHead.has("right")).toBe(false);
      expect(session().agentTimelineCursor.has("right")).toBe(false);

      queue.enqueue(
        "right",
        live(3, {
          type: "tool_call",
          callId: "paseo-change-request:review-9",
          name: "change_request_update",
          status: "completed",
          error: null,
          detail: { type: "plain_text", text: "Checks passed" },
        }),
      );
      queue.enqueue("left", live(4, readFile("ordinary", "notes.md")));
      queue.enqueue("right", live(4, reply("Ready to merge")));
      vi.runAllTimers();
      expect(commits).toEqual(["left", "right", "left"]);
      expect(gaps).toEqual([]);
      expect(session().observedDeliveredQueueIds).toEqual(
        new Map([
          ["left", new Set(["local", "wire", "notice:42"])],
          ["right", new Set(["review-9"])],
        ]),
      );
      expect(session().agentStreamTail.get("right")).toMatchObject([
        { kind: "assistant_message", text: "Build complete", timelineCursor: position(1, 2) },
        {
          kind: "tool_call",
          payload: {
            data: { callId: "paseo-change-request:review-9", detail: { text: "Checks passed" } },
          },
        },
      ]);
      expect(session().agentStreamHead.get("right")).toMatchObject([
        { kind: "assistant_message", text: "Ready to merge", timelineCursor: position(4) },
      ]);
      expect(session().agentStreamTail.get("left")?.at(-1)).toMatchObject({
        kind: "tool_call",
        payload: { data: { callId: "ordinary" } },
      });
      store.releaseAgentTimeline(serverId, "left");
      expect(session().observedDeliveredQueueIds).toEqual(
        new Map([["right", new Set(["review-9"])]]),
      );
      expect(session().agentTimelineCursor).toEqual(
        new Map([["right", { epoch, startSeq: 1, endSeq: 4 }]]),
      );
    } finally {
      queue.dispose();
    }
  });

  it("recovers a missing switch marker from the last committed cursor and discards queued work on teardown", () => {
    // Hidden tabs receive no frame, so the fallback timer must still drain both agents.
    vi.stubGlobal("requestAnimationFrame", undefined);
    const { queue, commits, gaps } = syncedQueue();
    const marker = live(2, {
      type: "provider_switch",
      fromProvider: "claude",
      toProvider: "codex",
      context: { includedItems: 1, truncated: false, charCount: 9, budgetChars: 100 },
    });
    try {
      queue.enqueue("left", marker);
      queue.enqueue("right", live(1, reply("Other chat")));
      vi.runAllTimers();
      expect(gaps).toEqual([{ agentId: "left", epoch, endSeq: 0 }]);
      expect(session().agentStreamTail.get("left")).toEqual([]);
      expect(session().agentTimelineCursor.has("left")).toBe(false);
      queue.enqueue(
        "left",
        live(1, { type: "user_message", messageId: "initial", text: "Summarize" }),
      );
      queue.enqueue("left", marker);
      queue.enqueue("left", live(3, reply("Summary")));
      queue.enqueue("right", {
        epoch,
        seq: 4,
        event: { type: "rewind", retireFromSeq: 1 },
        timestamp: at(4),
      });
      vi.runAllTimers();
      expect(gaps).toEqual([
        { agentId: "left", epoch, endSeq: 0 },
        { agentId: "right", epoch, endSeq: 1 },
      ]);
      expect(session().agentTimelineCursor).toEqual(
        new Map([
          ["left", { epoch, startSeq: 1, endSeq: 3, activeSegmentStartSeq: 2 }],
          ["right", { epoch, startSeq: 1, endSeq: 1 }],
        ]),
      );
      expect(session().agentStreamTail.get("left")).toMatchObject([
        { kind: "user_message", text: "Summarize" },
        {
          kind: "provider_switch",
          fromProvider: "claude",
          toProvider: "codex",
          timelineCursor: position(2),
        },
      ]);
      expect(session().agentStreamHead.get("right")).toMatchObject([{ text: "Other chat" }]);
      const beforeDispose = session();
      queue.enqueue("left", live(4, reply(" unpublished")));
      queue.enqueue("right", live(2, readFile("abandoned", "later.md")));
      queue.dispose();
      queue.flush();
      vi.runAllTimers();
      expect(commits).toEqual(["left", "right", "left", "right"]);
      expect(session()).toBe(beforeDispose);
    } finally {
      queue.dispose();
    }
  });

  it("blocks a pre-rewind tail before the frame commits without fencing another chat in the same epoch", () => {
    const saved = new Map<string, CachedTimeline>();
    const replica = createTimelineReplica({
      serverId,
      prepareAgent: async () => undefined,
      storage: {
        readTimeline: async () => undefined,
        commitTimeline(_server, id, timeline) {
          saved.set(id, timeline);
        },
      },
    });
    const owner = createViewedTimelineOwner({
      serverId,
      replica,
      applyTurnLiveness: () => {},
      replaceDemandedAgentIds: () => {},
      ports: {
        canCheckFreshness: () => false,
        observe: () => {
          throw new Error("unexpected subscription");
        },
        readCursor: () => undefined,
        fetchPage: async () => {
          throw new Error("unexpected fetch");
        },
        fetchLatestTail: async () => {
          throw new Error("unexpected tail fetch");
        },
        reportError: (error) => {
          throw error;
        },
      },
    });
    const old = page("left", 1, 3, [
      entry(1, readFile("original", "original.ts")),
      entry(2, { type: "user_message", messageId: "obsolete", text: "obsolete" }),
      entry(3, readFile("obsolete-tool", "old.ts")),
    ]);
    try {
      expect(owner.applyTimelineResponse(old)).toBe("applied");
      const before = saved.get("left");
      expect(before?.range).toEqual({ epoch, startSeq: 1, endSeq: 3 });
      owner.applyStreamEvent(
        "left",
        live(4, {
          type: "tool_call",
          callId: "original",
          name: "Read",
          status: "failed",
          error: { message: "File was removed" },
          detail: { type: "unknown", input: null, output: null },
        }),
      );
      owner.applyStreamEvent("left", live(5, reply("obsolete text")));
      owner.applyStreamEvent("left", {
        epoch,
        seq: 6,
        event: { type: "rewind", retireFromSeq: 2 },
        timestamp: at(6),
      });
      expect(owner.applyTimelineResponse({ ...old, reset: true })).toBe("stale");
      expect(saved.get("left")).toBe(before);
      expect(owner.applyTimelineResponse({ ...old, agentId: "right", requestId: "other" })).toBe(
        "applied",
      );
      owner.flushStreamAgent("left");
      expect(session().agentTimelineLatestRewind).toEqual(new Map([["left", { epoch, seq: 6 }]]));
      expect(session().agentStreamTail.get("left")).toMatchObject([
        {
          kind: "tool_call",
          timelineCursor: position(1, 4),
          payload: {
            data: {
              callId: "original",
              status: "failed",
              error: { message: "File was removed" },
              detail: { type: "read", filePath: "original.ts" },
            },
          },
        },
      ]);
      expect(session().agentStreamHead.has("left")).toBe(false);
      expect(saved.get("left")?.items).toEqual(session().agentStreamTail.get("left"));
      expect(saved.get("right")?.items.map((row) => row.kind)).toEqual([
        "tool_call",
        "user_message",
        "tool_call",
      ]);
      owner.applyStreamEvent("left", live(7, reply("Replacement"), "next"));
      owner.applyStreamEvent("right", live(4, reply("Still current")));
    } finally {
      owner.dispose();
    }
    expect(saved.get("left")).toMatchObject({
      range: { epoch, startSeq: 1, endSeq: 7 },
      items: [
        { kind: "tool_call", timelineCursor: position(1, 4) },
        {
          kind: "assistant_message",
          text: "Replacement",
          turnId: "next",
          timelineCursor: position(7),
        },
      ],
    });
    expect(saved.get("right")?.items.at(-1)).toMatchObject({
      text: "Still current",
      timelineCursor: position(4),
    });
    const committed = session();
    vi.runAllTimers();
    expect(session()).toBe(committed);
    expect(vi.getTimerCount()).toBe(0);
  });
});

function recover(
  payload: TimelineResponsePayload,
  currentCursor: TimelineCursor,
  currentTail: StreamItem[],
  currentHead: StreamItem[],
) {
  return processTimelineResponse({
    payload,
    currentCursor,
    currentTail,
    currentHead,
    isInitializing: false,
    hasActiveInitDeferred: false,
    initRequestDirection: "after",
    sendingClientMessageIds: [],
  });
}

describe("projected replies crossing live tool and prompt boundaries", () => {
  it("joins both sides of a steer without consuming an earlier reply with the same provider id, then retires by anchor", () => {
    const split = processAgentStreamEvents({
      currentTail: [],
      currentHead: [],
      currentCursor: undefined,
      events: [
        live(1, reply("Before read")),
        live(2, readFile("r", "config.ts")),
        live(3, reply("After")),
        live(4, { type: "user_message", messageId: "steer", text: "Explain" }),
        live(5, reply(" read")),
      ],
    });
    if (!split.cursor) throw new Error("No live cursor");
    expect(split.tail).toMatchObject([
      { kind: "assistant_message", text: "Before read" },
      { kind: "tool_call", timelineCursor: position(2) },
      { kind: "assistant_message", text: "After" },
      { kind: "user_message", text: "Explain" },
    ]);
    expect(split.head).toMatchObject([{ text: " read", timelineCursor: position(5) }]);
    const projected = recover(
      {
        ...page("left", 6, 6, [
          {
            ...entry(3, reply("After read: ready")),
            seqEnd: 6,
            collapsed: ["assistant_merge"],
            sourceSeqRanges: [
              { startSeq: 3, endSeq: 3 },
              { startSeq: 5, endSeq: 6 },
            ],
          },
        ]),
        direction: "after",
      },
      split.cursor,
      split.tail,
      split.head,
    );
    expect(projected.head).toEqual([]);
    expect(projected.tail).toEqual([
      split.tail[0],
      split.tail[1],
      {
        ...split.tail[2],
        text: "After read: ready",
        timelineCursor: position(3, 6),
        timestamp: at(3),
      },
      split.tail[3],
    ]);
    expect(projected.tail[0]).toBe(split.tail[0]);
    expect(projected.cursor).toEqual({ epoch, startSeq: 1, endSeq: 6 });
    const pending = createUserMessage({
      clientMessageId: "local-retry",
      text: "One more",
      timestamp: at(7),
    });
    const rewound = processAgentStreamEvents({
      currentTail: projected.tail,
      currentHead: [pending],
      currentCursor: projected.cursor ?? undefined,
      events: [
        { epoch, seq: 7, timestamp: at(7), event: { type: "rewind", retireFromSeq: 4 } },
        live(6, reply("old suffix")),
      ],
    });
    expect(rewound.tail).toEqual(projected.tail.slice(0, 3));
    expect(rewound.head).toEqual([pending]);
    expect(rewound.cursor).toEqual({ epoch, startSeq: 1, endSeq: 7 });
    expect(rewound.sideEffects).toEqual([]);
  });

  it("moves a completed tool to its recovered start without losing detail or duplicating it when pagination connects the windows", () => {
    const recent = processAgentStreamEvents({
      currentTail: [],
      currentHead: [],
      currentCursor: { epoch, startSeq: 7, endSeq: 7, activeSegmentStartSeq: 7 },
      events: [
        live(8, {
          type: "tool_call",
          name: "Read",
          callId: "r",
          status: "completed",
          error: null,
          detail: { type: "read", filePath: "report.md", content: "Full report" },
        }),
        live(9, reply("Latest reply")),
      ],
    });
    if (!recent.cursor) throw new Error("No recent cursor");
    const jump: TimelineResponsePayload = {
      ...page("left", 1, 3, [
        entry(1, { type: "user_message", messageId: "prompt", text: "Inspect" }),
        {
          ...entry(2, {
            type: "tool_call",
            callId: "r",
            name: "Read",
            status: "completed",
            error: null,
            detail: { type: "read", filePath: "report.md" },
            detailOmitted: true,
          }),
          seqEnd: 8,
          sourceSeqRanges: [
            { startSeq: 2, endSeq: 2 },
            { startSeq: 8, endSeq: 8 },
          ],
          collapsed: ["tool_lifecycle"],
        },
        entry(3, { type: "assistant_message", messageId: "earlier", text: "Waiting for report" }),
        entry(4, readFile("outside", "other.ts")),
      ]),
      direction: "before",
      mergeWindow: true,
      hasNewer: true,
      window: { minSeq: 1, maxSeq: 9, nextSeq: 10 },
      activeSegmentStartSeq: 0,
    };
    const jumped = recover(jump, recent.cursor, recent.tail, recent.head);
    expect(jumped.cursor).toEqual({
      ...recent.cursor,
      retainedRanges: [{ startSeq: 1, endSeq: 3, hasOlder: false }],
    });
    expect(jumped.older).toBe("none");
    expect(jumped.tail).toMatchObject([
      { kind: "user_message", text: "Inspect" },
      {
        kind: "tool_call",
        id: recent.tail[0].id,
        timelineCursor: position(2, 8),
        payload: {
          data: {
            status: "completed",
            detail: { type: "read", filePath: "report.md", content: "Full report" },
          },
        },
      },
      { kind: "assistant_message", text: "Waiting for report" },
    ]);
    expect(jumped.head).toBe(recent.head);
    if (!jumped.cursor) throw new Error("No jump cursor");
    const bridge: TimelineResponsePayload = {
      ...page("left", 4, 6, [
        entry(4, { type: "user_message", text: "Check again", messageId: "follow-up" }),
      ]),
      direction: "before",
      mergeWindow: true,
      hasNewer: true,
      window: jump.window,
      retirements: [{ retireFromSeq: 5, seq: 6 }],
    };
    const failed = recover(
      { ...bridge, error: "history unavailable" },
      jumped.cursor,
      jumped.tail,
      jumped.head,
    );
    expect(failed.error).toBe("history unavailable");
    expect(failed.tail).toBe(jumped.tail);
    expect(failed.head).toBe(jumped.head);
    expect(failed.cursor).toBe(jumped.cursor);
    expect(failed.sideEffects).toEqual([]);
    const joined = recover(bridge, jumped.cursor, failed.tail, failed.head);
    expect(joined.cursor).toEqual({ epoch, startSeq: 1, endSeq: 9, activeSegmentStartSeq: 7 });
    expect(joined.older).toBe("unchanged");
    expect(joined.tail).toMatchObject([
      { kind: "user_message", text: "Inspect" },
      jumped.tail[1],
      { kind: "assistant_message", text: "Waiting for report" },
      { kind: "user_message", text: "Check again" },
    ]);
    expect(joined.head).toBe(recent.head);
  });
});
