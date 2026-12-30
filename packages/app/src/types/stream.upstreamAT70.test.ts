import { describe, expect, it } from "vitest";
import type {
  AgentProvider,
  AgentTimelineItem,
  ToolCallDetail,
} from "@getpaseo/protocol/agent-types";
import type { AgentStreamEventPayload } from "@getpaseo/protocol/messages";
import {
  applyStreamEvent,
  createPendingProviderSwitchItem,
  createUserMessage,
  flushHeadToTail,
  normalizeChunk,
  reduceStreamUpdate,
  replaceWithCanonicalStream,
  type StreamItem,
} from "./stream";

const t0 = new Date("2026-12-30T00:00:00.000Z");
const t1 = new Date("2026-12-30T00:00:01.000Z");
const t2 = new Date("2026-12-30T00:00:02.000Z");

function timeline(
  item: AgentTimelineItem,
  provider: AgentProvider = "codex",
  turnId?: string,
): AgentStreamEventPayload {
  return {
    type: "timeline",
    provider,
    ...(turnId ? { turnId } : {}),
    item,
  };
}

function assistant(text: string, messageId?: string, turnId?: string): AgentStreamEventPayload {
  return timeline(
    { type: "assistant_message", text, ...(messageId ? { messageId } : {}) },
    "codex",
    turnId,
  );
}

function user(
  text: string,
  options: {
    clientMessageId?: string;
    messageId?: string;
    images?: AgentTimelineItem extends never
      ? never
      : Extract<AgentTimelineItem, { type: "user_message" }>["images"];
  } = {},
): AgentStreamEventPayload {
  return timeline({
    type: "user_message",
    text,
    ...(options.clientMessageId ? { clientMessageId: options.clientMessageId } : {}),
    ...(options.messageId ? { messageId: options.messageId } : {}),
    ...(options.images ? { images: options.images } : {}),
  });
}

type ToolStatus = "running" | "completed" | "failed" | "canceled";

function tool(
  callId: string,
  status: ToolStatus,
  detail: ToolCallDetail,
  turnId = "turn-1",
  provider: AgentProvider = "codex",
): AgentStreamEventPayload {
  if (status === "running") {
    return timeline(
      { type: "tool_call", callId, name: "shell", status: "running", detail, error: null },
      provider,
      turnId,
    );
  }
  if (status === "completed") {
    return timeline(
      { type: "tool_call", callId, name: "shell", status: "completed", detail, error: null },
      provider,
      turnId,
    );
  }
  if (status === "failed") {
    return timeline(
      {
        type: "tool_call",
        callId,
        name: "shell",
        status: "failed",
        detail,
        error: { message: "failed" },
      },
      provider,
      turnId,
    );
  }
  return timeline(
    { type: "tool_call", callId, name: "shell", status: "canceled", detail, error: null },
    provider,
    turnId,
  );
}

function itemKinds(items: StreamItem[]): StreamItem["kind"][] {
  return items.map((item) => item.kind);
}

describe("stream upstream AT projections and boundaries", () => {
  it("projects text and image-only user events while ignoring a blank prompt", () => {
    const text = applyStreamEvent({
      tail: [],
      head: [],
      event: user("hello\r\nworld", { clientMessageId: "client-text", messageId: "server-text" }),
      timestamp: t0,
    });
    expect(text.tail).toMatchObject([
      {
        kind: "user_message",
        clientMessageId: "client-text",
        messageId: "server-text",
        text: "hello\nworld",
      },
    ]);
    expect(text.head).toEqual([]);

    const image = applyStreamEvent({
      tail: text.tail,
      head: text.head,
      event: user("", {
        clientMessageId: "client-image",
        images: [
          {
            id: "image-1",
            fileName: "diagram.png",
            mimeType: "image/png",
            size: 42,
            path: "/uploads/diagram.png",
          },
        ],
      }),
      timestamp: t1,
    });
    expect(image.tail).toHaveLength(2);
    expect(image.tail[1]).toMatchObject({
      kind: "user_message",
      clientMessageId: "client-image",
      text: "",
      images: [{ id: "image-1", storageType: "daemon-upload" }],
    });

    const blank = applyStreamEvent({
      tail: image.tail,
      head: image.head,
      event: user("\r\n"),
      timestamp: t2,
    });
    expect(blank.tail).toBe(image.tail);
    expect(blank.head).toBe(image.head);
  });

  it("merges assistant chunks, flushes at a tool boundary, and creates a new segment after it", () => {
    const first = applyStreamEvent({
      tail: [],
      head: [],
      event: assistant("Hello ", "reply-1", "turn-1"),
      timestamp: t0,
    });
    const second = applyStreamEvent({
      tail: first.tail,
      head: first.head,
      event: assistant("world", "reply-1", "turn-1"),
      timestamp: t1,
    });
    expect(second.tail).toEqual([]);
    expect(second.head).toMatchObject([
      { kind: "assistant_message", id: "reply-1", messageId: "reply-1", text: "Hello world" },
    ]);

    const boundary = applyStreamEvent({
      tail: second.tail,
      head: second.head,
      event: tool(
        "call-boundary",
        "running",
        { type: "shell", command: "pwd", cwd: "/repo" },
        "turn-1",
      ),
      timestamp: t2,
    });
    expect(itemKinds(boundary.tail)).toEqual(["assistant_message", "tool_call"]);
    expect(boundary.head).toEqual([]);

    const resumed = applyStreamEvent({
      tail: boundary.tail,
      head: boundary.head,
      event: assistant("again", "reply-1", "turn-1"),
      timestamp: new Date("2026-12-30T00:00:03.000Z"),
    });
    expect(resumed.tail).toEqual(boundary.tail);
    expect(resumed.head).toHaveLength(1);
    expect(resumed.head[0]).toMatchObject({
      kind: "assistant_message",
      messageId: "reply-1",
      text: "again",
    });
    expect(resumed.head[0]?.id).toMatch(/^reply-1:segment:/);
  });

  it("merges tool lifecycle updates by turn-scoped identity and keeps a replay referentially stable", () => {
    const runningEvent = tool("call-1", "running", {
      type: "unknown",
      input: { command: "pwd" },
      output: null,
    });
    const running = reduceStreamUpdate([], runningEvent, t0);
    const replay = reduceStreamUpdate(running, runningEvent, t0);
    expect(replay).toBe(running);

    const completed = reduceStreamUpdate(
      replay,
      tool("call-1", "completed", {
        type: "unknown",
        input: null,
        output: { stdout: "/repo", exitCode: 0 },
      }),
      t2,
    );
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({
      kind: "tool_call",
      turnId: "turn-1",
      payload: {
        source: "agent",
        data: {
          callId: "call-1",
          status: "completed",
          detail: {
            type: "unknown",
            input: { command: "pwd" },
            output: { stdout: "/repo", exitCode: 0 },
          },
        },
      },
    });

    const secondTurn = reduceStreamUpdate(
      completed,
      tool(
        "call-1",
        "completed",
        { type: "unknown", input: null, output: { stdout: "again" } },
        "turn-2",
      ),
      new Date("2026-12-30T00:00:03.000Z"),
    );
    expect(secondTurn).toHaveLength(2);
    expect(secondTurn.map((item) => item.kind)).toEqual(["tool_call", "tool_call"]);
    expect(secondTurn.map((item) => item.turnId)).toEqual(["turn-1", "turn-2"]);
  });

  it("replaces a repeated plugin projection in place instead of appending a duplicate row", () => {
    const first = reduceStreamUpdate(
      [],
      timeline({
        type: "plugin",
        id: "review-1",
        pluginId: "review",
        kind: "status",
        version: 1,
        data: { state: "running" },
      }),
      t0,
    );
    const second = reduceStreamUpdate(
      first,
      timeline({
        type: "plugin",
        id: "review-1",
        pluginId: "review",
        kind: "status",
        version: 1,
        data: { state: "complete" },
      }),
      t1,
    );
    expect(second).toHaveLength(1);
    expect(second[0]).toMatchObject({
      kind: "plugin",
      id: "review/review-1",
      pluginId: "review",
      pluginItemId: "review-1",
      data: { state: "complete" },
    });
    expect(second[0]?.id).toBe(first[0]?.id);
  });

  it("upgrades an optimistic provider switch once and deduplicates its anchored replay", () => {
    const pending = createPendingProviderSwitchItem({
      clientMessageId: "switch-client",
      fromProvider: "claude",
      toProvider: "codex",
      fromModel: "sonnet",
      toModel: "gpt-5.4",
      timestamp: t0,
    });
    const timelineCursor = { epoch: "epoch-1", seq: 8, anchorSeq: 8 };
    const event = timeline({
      type: "provider_switch",
      fromProvider: "claude",
      toProvider: "codex",
      fromModel: "sonnet",
      toModel: "gpt-5.4",
      fromSessionId: "claude-session",
      toSessionId: "codex-session",
      context: { includedItems: 3, truncated: false, charCount: 120, budgetChars: 1000 },
    });

    const committed = reduceStreamUpdate([pending], event, t1, { timelineCursor });
    expect(committed).toHaveLength(1);
    expect(committed[0]).toMatchObject({
      kind: "provider_switch",
      id: pending.id,
      fromProvider: "claude",
      toProvider: "codex",
      timelineCursor,
      fromSessionId: "claude-session",
      toSessionId: "codex-session",
    });

    const replay = reduceStreamUpdate(committed, event, t2, { timelineCursor });
    expect(replay).toBe(committed);
  });

  it("reconciles a canonical prompt while retaining newer live assistant continuity", () => {
    const local = createUserMessage({
      id: "client-prompt",
      clientMessageId: "client-prompt",
      text: "local draft",
      timestamp: t0,
    });
    const canonicalUser = createUserMessage({
      id: "server-prompt",
      clientMessageId: "client-prompt",
      messageId: "server-prompt",
      text: "canonical prompt",
      timestamp: t1,
      timelineCursor: { epoch: "epoch-1", seq: 1, anchorSeq: 1 },
    });
    const canonicalAssistant: StreamItem = {
      kind: "assistant_message",
      id: "reply-1",
      messageId: "reply-1",
      text: "partial",
      timestamp: t1,
      timelineCursor: { epoch: "epoch-1", seq: 2, anchorSeq: 2 },
    };
    const liveAssistant: StreamItem = {
      kind: "assistant_message",
      id: "reply-live",
      messageId: "reply-1",
      text: "partial plus live",
      timestamp: t2,
      timelineCursor: { epoch: "epoch-1", seq: 3, anchorSeq: 3 },
    };

    const result = replaceWithCanonicalStream({
      canonical: [canonicalUser, canonicalAssistant],
      previousTail: [local],
      previousHead: [liveAssistant],
      sendingClientMessageIds: ["client-prompt"],
      preserveContinuity: true,
      canonicalCoverage: { epoch: "epoch-1", endSeq: 2 },
    });

    expect(result.acknowledgedClientMessageIds).toEqual(["client-prompt"]);
    expect(result.tail).toMatchObject([
      { kind: "user_message", id: "client-prompt", messageId: "server-prompt" },
    ]);
    expect(result.head).toMatchObject([
      { kind: "assistant_message", messageId: "reply-1", text: "partial plus live" },
    ]);
    expect(result.tail).toHaveLength(1);
    expect(result.head).toHaveLength(1);
  });

  it("flushes a head once, finalizes reasoning, and does not duplicate an existing row id", () => {
    const existing: StreamItem = {
      kind: "assistant_message",
      id: "assistant-existing",
      text: "already committed",
      timestamp: t0,
    };
    const duplicate: StreamItem = {
      kind: "assistant_message",
      id: "assistant-existing",
      text: "duplicate head",
      timestamp: t1,
    };
    const thought: StreamItem = {
      kind: "thought",
      id: "thought-live",
      text: "thinking",
      timestamp: t1,
      status: "loading",
    };

    const flushed = flushHeadToTail([existing], [duplicate, thought]);
    expect(flushed).toHaveLength(2);
    expect(flushed[0]).toBe(existing);
    expect(flushed[1]).toMatchObject({ kind: "thought", id: "thought-live", status: "ready" });
  });

  it("handles empty chunks and empty error text without synthesizing user or assistant rows", () => {
    expect(normalizeChunk("")).toEqual({ chunk: "", hasContent: false });
    expect(normalizeChunk("\r\n")).toEqual({ chunk: "\n", hasContent: false });
    expect(normalizeChunk("a\r\nb")).toEqual({ chunk: "a\nb", hasContent: true });

    const emptyAssistant = reduceStreamUpdate([], assistant("\r\n"), t0);
    expect(emptyAssistant).toEqual([]);
    const emptyReasoning = reduceStreamUpdate(
      [],
      timeline({ type: "reasoning", text: " \r\n " }, "codex", "turn-empty"),
      t0,
    );
    expect(emptyReasoning).toEqual([]);

    const error = reduceStreamUpdate([], timeline({ type: "error", message: "" }), t1);
    expect(error).toMatchObject([
      { kind: "notification", sourceType: "error", level: "error", message: "" },
    ]);
  });
});
