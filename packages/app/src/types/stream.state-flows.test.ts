import { describe, expect, it } from "vitest";
import type { AgentStreamEventPayload } from "@getpaseo/protocol/messages";
import {
  applyStreamEvent,
  createUserMessage,
  flushHeadToTail,
  hydrateStreamState,
  reduceStreamUpdate,
  replaceWithCanonicalStream,
  type StreamItem,
} from "./stream";

function assistant(text: string, messageId?: string): AgentStreamEventPayload {
  return {
    type: "timeline",
    provider: "codex",
    item: { type: "assistant_message", text, ...(messageId ? { messageId } : {}) },
  } satisfies AgentStreamEventPayload;
}

function tool(status: "running" | "completed", output: string | null): AgentStreamEventPayload {
  return {
    type: "timeline",
    provider: "codex",
    item: {
      type: "tool_call",
      callId: "call-1",
      name: "read",
      status,
      error: null,
      detail:
        output === null
          ? { type: "read", filePath: "/repo/file.ts" }
          : { type: "read", filePath: "/repo/file.ts", content: output },
    },
  } satisfies AgentStreamEventPayload;
}

function user(text: string, clientMessageId: string): AgentStreamEventPayload {
  return {
    type: "timeline",
    provider: "codex",
    item: { type: "user_message", text, clientMessageId },
  } satisfies AgentStreamEventPayload;
}

describe("stream state flows", () => {
  it("keeps assistant chunks in the head until a turn completion commits one contiguous message", () => {
    const first = applyStreamEvent({
      tail: [],
      head: [],
      event: assistant("Hello ", "message-1"),
      timestamp: new Date(1000),
    });
    const second = applyStreamEvent({
      tail: first.tail,
      head: first.head,
      event: assistant("world", "message-1"),
      timestamp: new Date(1001),
    });
    expect(second.tail).toEqual([]);
    expect(second.head).toHaveLength(1);
    expect(second.head[0]).toMatchObject({ kind: "assistant_message", text: "Hello world" });

    const completed = applyStreamEvent({
      tail: second.tail,
      head: second.head,
      event: { type: "turn_completed", provider: "codex" },
      timestamp: new Date(1002),
    });
    expect(completed.head).toEqual([]);
    expect(completed.tail).toHaveLength(1);
    expect(completed.tail[0]).toMatchObject({ kind: "assistant_message", text: "Hello world" });
  });

  it("merges a tool completion into the running row without duplicating the call", () => {
    const running = reduceStreamUpdate([], tool("running", null), new Date(1000));
    const completed = reduceStreamUpdate(running, tool("completed", "contents"), new Date(1001));
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({
      kind: "tool_call",
      payload: {
        source: "agent",
        data: { callId: "call-1", status: "completed" },
      },
    });
    const toolItem = completed[0];
    expect(toolItem?.kind).toBe("tool_call");
    if (toolItem?.kind === "tool_call" && toolItem.payload.source === "agent") {
      expect(toolItem.payload.data.detail).toEqual(
        expect.objectContaining({ content: "contents" }),
      );
    }
  });

  it("reconciles a submitted prompt into canonical order while retaining the assistant already streamed after it", () => {
    const submitted = createUserMessage({
      id: "client-1",
      clientMessageId: "client-1",
      text: "Ship it",
      timestamp: new Date(1000),
    });
    const streamed = hydrateStreamState([
      { event: assistant("Done", "assistant-1"), timestamp: new Date(1001) },
    ]);
    const replacement = replaceWithCanonicalStream({
      canonical: [
        {
          ...submitted,
          id: "server-message-1",
          messageId: "server-message-1",
          timelineCursor: { epoch: "epoch-1", seq: 1, anchorSeq: 1 },
        },
        ...streamed,
      ],
      previousTail: [submitted],
      previousHead: [],
      sendingClientMessageIds: ["client-1"],
      preserveContinuity: true,
      canonicalCoverage: { epoch: "epoch-1", endSeq: 2 },
    });
    expect(replacement.tail.map((item) => item.kind)).toEqual([
      "user_message",
      "assistant_message",
    ]);
    expect(replacement.tail[0]).toMatchObject({
      id: "client-1",
      clientMessageId: "client-1",
      messageId: "server-message-1",
    });
    expect(replacement.acknowledgedClientMessageIds).toEqual(["client-1"]);
  });

  it("finalizes reasoning before a cancellation and keeps later canonical rows separate", () => {
    const started = reduceStreamUpdate(
      [],
      { type: "turn_started", provider: "codex", turnId: "turn-1" },
      new Date(1000),
    );
    const reasoning = reduceStreamUpdate(
      started,
      {
        type: "timeline",
        provider: "codex",
        item: { type: "reasoning", text: "Inspecting" },
      },
      new Date(1001),
    );
    const canceled = reduceStreamUpdate(
      reasoning,
      { type: "turn_canceled", provider: "codex", reason: "user canceled" },
      new Date(1002),
    );
    const followUp = reduceStreamUpdate(canceled, user("Continue", "client-2"), new Date(1003));
    expect(canceled).toHaveLength(1);
    expect(canceled[0]).toMatchObject({ kind: "thought", text: "Inspecting", status: "ready" });
    expect(followUp.map((item) => item.kind)).toEqual(["thought", "user_message"]);
  });

  it("flushes a mixed head in order before a non-streaming user event is appended", () => {
    const head: StreamItem[] = [
      {
        kind: "thought",
        id: "thought-1",
        text: "Thinking",
        status: "loading",
        timestamp: new Date(1000),
      },
      { kind: "assistant_message", id: "assistant-1", text: "Answer", timestamp: new Date(1001) },
    ];
    const flushed = flushHeadToTail([], head);
    const applied = applyStreamEvent({
      tail: flushed,
      head: [],
      event: user("Follow up", "client-3"),
      timestamp: new Date(1002),
    });
    expect(applied.head).toEqual([]);
    expect(applied.tail.map((item) => item.kind)).toEqual([
      "thought",
      "assistant_message",
      "user_message",
    ]);
    expect(applied.tail[0]).toMatchObject({ status: "ready" });
  });
});
