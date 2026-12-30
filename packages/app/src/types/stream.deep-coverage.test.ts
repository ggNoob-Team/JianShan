import { describe, expect, it } from "vitest";
import type { AgentStreamEventPayload } from "@getpaseo/protocol/messages";
import {
  appendSubmittedUserMessage,
  applyStreamEvent,
  createUserMessage,
  flushHeadToTail,
  handoffCreatedAgentUserMessageToStream,
  hydrateStreamState,
  isUnreconciledLocalUserMessage,
  mergeAgentToolCallItem,
  mergeToolCallDetail,
  removeSubmittedUserMessage,
  replaceWithCanonicalStream,
  upsertUserMessageAcrossStream,
  type AgentToolCallItem,
  type StreamItem,
  type UserMessageItem,
} from "./stream";

const t0 = new Date("2026-01-01T00:00:00.000Z");
const t1 = new Date("2026-01-01T00:00:01.000Z");

function user(clientMessageId: string, text: string, id = clientMessageId): UserMessageItem {
  return createUserMessage({ id, clientMessageId, text, timestamp: t0 });
}

function assistant(text: string, id = text): StreamItem {
  return { kind: "assistant_message", id, text, timestamp: t0 };
}

function tool(
  status: "running" | "completed" | "failed" | "canceled",
  detail: AgentToolCallItem["payload"]["data"]["detail"],
): AgentToolCallItem {
  return {
    kind: "tool_call",
    id: "tool-row",
    timestamp: t0,
    turnId: "turn-1",
    payload: {
      source: "agent",
      data: {
        provider: "codex",
        callId: "call-1",
        name: "exec",
        status,
        error: status === "failed" ? { message: "failed" } : null,
        detail,
        metadata: { first: true },
      },
    },
  };
}

describe("stream state deep coverage", () => {
  it("requires a stable identity and keeps only meaningful optional fields", () => {
    expect(() => createUserMessage({ text: "missing", timestamp: t0 })).toThrow(
      "User message identity is required",
    );
    const message = createUserMessage({
      clientMessageId: "client-1",
      messageId: "message-1",
      turnId: "turn-1",
      text: "hello",
      timestamp: t0,
      images: [],
      attachments: [],
    });
    expect(message).toEqual({
      kind: "user_message",
      id: "client-1",
      clientMessageId: "client-1",
      messageId: "message-1",
      turnId: "turn-1",
      text: "hello",
      timestamp: t0,
    });
    expect(isUnreconciledLocalUserMessage(message)).toBe(false);
    expect(isUnreconciledLocalUserMessage(user("client-2", "pending"))).toBe(true);
  });

  it("appends submitted messages to the active head and rejects duplicate submissions", () => {
    const pending = user("client-1", "hello");
    const head = [assistant("thinking")];
    expect(appendSubmittedUserMessage({ tail: [], head, message: pending })).toEqual({
      tail: [],
      head: [...head, pending],
    });
    expect(() =>
      appendSubmittedUserMessage({ tail: [pending], head: [], message: pending }),
    ).toThrow("Submitted user message already exists: client-1");
    const noClientMessage: UserMessageItem = {
      kind: "user_message",
      id: "no-client",
      text: "wrong",
      timestamp: t0,
    };
    expect(() =>
      appendSubmittedUserMessage({ tail: [], head: [], message: noClientMessage }),
    ).toThrow("Submitted user message requires client identity");
  });

  it("removes only unreconciled submitted rows and preserves canonical rows", () => {
    const pending = user("client-1", "hello");
    const canonical = createUserMessage({
      id: "canonical",
      clientMessageId: "client-1",
      messageId: "message-1",
      text: "hello",
      timestamp: t1,
    });
    const result = removeSubmittedUserMessage({
      tail: [pending, canonical],
      head: [],
      clientMessageId: "client-1",
    });
    expect(result.tail).toEqual([canonical]);
    const canonicalTail = [canonical];
    expect(
      removeSubmittedUserMessage({ tail: canonicalTail, head: [], clientMessageId: "other" }).tail,
    ).toBe(canonicalTail);
  });

  it("reconciles a canonical user message across tail and head and reports acknowledgement", () => {
    const pending = user("client-1", "hello");
    const result = upsertUserMessageAcrossStream({
      tail: [assistant("before")],
      head: [pending],
      message: createUserMessage({
        id: "server-message",
        messageId: "server-message",
        clientMessageId: "client-1",
        text: "hello from server",
        timestamp: t1,
      }),
      insert: "tail",
      presentation: "incoming",
    });
    expect(result.location?.matched).toBe(true);
    expect(result.location?.message.clientMessageId).toBe("client-1");
    expect(result.head).toMatchObject([
      { kind: "user_message", messageId: "server-message", text: "hello from server" },
    ]);
    expect(result.tail).toHaveLength(1);
    expect(result.tail[0]).toMatchObject({ kind: "assistant_message", text: "before" });
  });

  it("merges unknown tool details without downgrading known detail and preserves terminal failure", () => {
    const shell = {
      type: "shell",
      command: "npm test",
      cwd: "/repo",
    } satisfies AgentToolCallItem["payload"]["data"]["detail"];
    const unknown = {
      type: "unknown",
      input: null,
      output: null,
    } satisfies AgentToolCallItem["payload"]["data"]["detail"];
    expect(mergeToolCallDetail(shell, unknown)).toBe(shell);
    expect(mergeToolCallDetail(unknown, shell)).toBe(shell);

    const merged = mergeAgentToolCallItem(
      tool("completed", shell),
      {
        provider: "codex",
        callId: "call-1",
        name: "exec",
        status: "running",
        error: null,
        detail: unknown,
        metadata: { second: true },
      },
      t1,
    );
    expect(merged.payload.data.status).toBe("completed");
    expect(merged.payload.data.detail).toBe(shell);
    expect(merged.payload.data.metadata).toEqual({ first: true, second: true });
  });

  it("hydrates canonical events into committed rows and flushes active rows in order", () => {
    const events: Array<{ event: AgentStreamEventPayload; timestamp: Date }> = [
      { event: { type: "turn_started", provider: "codex", turnId: "turn-1" }, timestamp: t0 },
      {
        event: {
          type: "timeline",
          provider: "codex",
          item: { type: "reasoning", text: "Inspect " },
        },
        timestamp: t0,
      },
      {
        event: {
          type: "timeline",
          provider: "codex",
          item: { type: "assistant_message", text: "answer" },
        },
        timestamp: t1,
      },
      { event: { type: "turn_completed", provider: "codex", turnId: "turn-1" }, timestamp: t1 },
    ];
    const hydrated = hydrateStreamState(events, { source: "canonical" });
    expect(hydrated.map((item) => item.kind)).toEqual(["thought", "assistant_message"]);
    expect(hydrated[0]).toMatchObject({ text: "Inspect ", status: "ready" });
    expect(
      flushHeadToTail(
        [],
        [{ kind: "thought", id: "x", text: "thinking", status: "loading", timestamp: t0 }],
      ),
    ).toMatchObject([{ kind: "thought", status: "ready" }]);
  });

  it("replaces canonical state while retaining an unmatched local submission", () => {
    const pending = user("client-1", "send me");
    const result = replaceWithCanonicalStream({
      previousTail: [pending],
      previousHead: [],
      canonical: [assistant("canonical")],
      sendingClientMessageIds: ["client-1"],
      preserveContinuity: false,
      canonicalCoverage: { epoch: "epoch-1", endSeq: 10 },
    });
    expect(result.tail).toMatchObject([
      { kind: "assistant_message", text: "canonical" },
      { kind: "user_message", clientMessageId: "client-1" },
    ]);
    expect(result.head).toEqual([]);
  });

  it("applies live assistant chunks, non-streaming notifications, and completion events", () => {
    const first = applyStreamEvent({
      tail: [],
      head: [],
      event: {
        type: "timeline",
        provider: "codex",
        item: { type: "assistant_message", text: "hello" },
      },
      timestamp: t0,
    });
    const second = applyStreamEvent({
      tail: first.tail,
      head: first.head,
      event: {
        type: "timeline",
        provider: "codex",
        item: { type: "assistant_message", text: " world" },
      },
      timestamp: t1,
    });
    expect(second.head[0]).toMatchObject({ kind: "assistant_message", text: "hello world" });
    const notification = applyStreamEvent({
      tail: [],
      head: second.head,
      event: {
        type: "timeline",
        provider: "codex",
        item: { type: "notification", level: "info", message: "done" },
      },
      timestamp: t1,
    });
    expect(notification.tail.map((item) => item.kind)).toEqual([
      "assistant_message",
      "notification",
    ]);
    expect(notification.head).toEqual([]);
  });

  it("hands a created agent prompt into the stream without duplicating an existing row", () => {
    const pending = user("client-1", "create child");
    const first = handoffCreatedAgentUserMessageToStream({
      tail: [pending],
      head: [],
      message: createUserMessage({
        id: "canonical",
        messageId: "canonical",
        text: "create child",
        timestamp: t1,
      }),
    });
    expect(first.tail).toHaveLength(1);
    expect(first.tail[0]).toMatchObject({ messageId: "canonical", text: "create child" });
  });
});
