import { describe, expect, test } from "vitest";

import { getUserMessageText, OmpHistoryMapper, streamOmpCoreHistory } from "./message-history.js";
import type { OmpAgentMessage } from "./rpc-types.js";

describe("OMP transcript mapping", () => {
  test("joins text blocks while ignoring image-only content", () => {
    expect(
      getUserMessageText([
        { type: "text", text: "first" },
        { type: "image", data: "AAAA", mimeType: "image/png" },
        { type: "text", text: "second" },
      ]),
    ).toBe("first\n\nsecond");
  });

  test("keeps tool calls running until the matching result closes the transcript item", async () => {
    const messages: OmpAgentMessage[] = [
      { role: "user", content: "inspect the project" },
      {
        role: "assistant",
        responseId: "response-1",
        content: [
          { type: "thinking", thinking: "I should inspect files." },
          { type: "toolCall", id: "call-1", name: "bash", arguments: { command: "pwd" } },
          { type: "text", text: "I will check the working directory." },
        ],
      },
      {
        role: "toolResult",
        toolCallId: "call-1",
        toolName: "bash",
        content: [{ type: "text", text: "/workspace/project" }],
      },
    ];

    expect(await new OmpHistoryMapper("omp").mapMessages(messages)).toEqual([
      {
        type: "timeline",
        provider: "omp",
        item: { type: "user_message", text: "inspect the project" },
      },
      {
        type: "timeline",
        provider: "omp",
        item: { type: "reasoning", text: "I should inspect files." },
      },
      {
        type: "timeline",
        provider: "omp",
        item: {
          type: "tool_call",
          callId: "call-1",
          name: "bash",
          status: "running",
          detail: { type: "shell", command: "pwd" },
          error: null,
        },
      },
      {
        type: "timeline",
        provider: "omp",
        item: {
          type: "assistant_message",
          text: "I will check the working directory.",
          messageId: "response-1",
        },
      },
      {
        type: "timeline",
        provider: "omp",
        item: {
          type: "tool_call",
          callId: "call-1",
          name: "bash",
          status: "completed",
          detail: { type: "shell", command: "pwd", output: "/workspace/project", exitCode: null },
          error: null,
        },
      },
    ]);
  });

  test("streams the same mapped transcript through the async history adapter", async () => {
    const messages: OmpAgentMessage[] = [
      { role: "user", content: [{ type: "text", text: "hello" }] },
      { role: "assistant", content: [{ type: "text", text: "hi" }] },
    ];

    const events = [];
    for await (const event of streamOmpCoreHistory("omp", messages, [
      { id: "user-1", text: "hello" },
    ])) {
      events.push(event);
    }

    expect(events).toEqual([
      {
        type: "timeline",
        provider: "omp",
        item: { type: "user_message", text: "hello", messageId: "user-1" },
      },
      {
        type: "timeline",
        provider: "omp",
        item: { type: "assistant_message", text: "hi", messageId: "omp-history-assistant-1" },
      },
    ]);
  });
});
