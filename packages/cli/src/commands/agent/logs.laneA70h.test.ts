import { expect, test } from "vitest";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";

import { createFollowTranscriptWriter } from "./logs.js";

function collect(items: AgentTimelineItem[], filter?: string): string {
  let output = "";
  const writer = createFollowTranscriptWriter((chunk) => {
    output += chunk;
  }, filter);
  for (const item of items) writer.push(item, "turn-1");
  writer.end();
  return output;
}

test("follow logs apply tool and error filters while preserving non-matching stream boundaries", () => {
  const items: AgentTimelineItem[] = [
    { type: "assistant_message", text: "before", messageId: "message-1" },
    {
      type: "tool_call",
      callId: "tool-1",
      name: "shell",
      status: "completed",
      error: null,
      detail: { type: "shell", command: "pwd", cwd: "/workspace" },
    },
    { type: "error", message: "provider failed" },
    { type: "assistant_message", text: "after", messageId: "message-2" },
  ];

  expect(collect(items, "tools")).toBe("[Shell] pwd\n");
  expect(collect(items, "errors")).toBe("[Error] provider failed\n");
  expect(collect(items, "text")).toBe("before\nafter\n");
});

test("follow logs match unknown filters by item type and close streamed text before visible events", () => {
  const items: AgentTimelineItem[] = [
    { type: "assistant_message", text: "partial", messageId: "message-1" },
    { type: "user_message", text: "question" },
    { type: "assistant_message", text: "answer", messageId: "message-2" },
  ];

  expect(collect(items, "user_message")).toBe("[User] question\n");
  expect(collect(items)).toBe("partial\n[User] question\nanswer\n");
});
