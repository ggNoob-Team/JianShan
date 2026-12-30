import type { SessionMessageAssistant, SessionMessageInfo } from "@opencode/client";
import { expect, test } from "vitest";

import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type { AgentStreamEvent } from "../../../agent-sdk-types.js";
import { projectTimelineRows } from "../../../timeline-projection.js";
import { collectTimelineSnapshot } from "../test-utils/v2-timeline.js";
import { V2Timeline } from "./timeline.js";

function assistant(
  id: string,
  content: SessionMessageAssistant["content"],
  time: { created: number; completed?: number } = { created: 2 },
): SessionMessageAssistant {
  return {
    id,
    type: "assistant",
    agent: "build",
    model: { providerID: "test", id: "model" },
    time,
    content,
  };
}

function user(
  id: string,
  text: string,
  metadata?: Record<string, JsonValue>,
): Extract<SessionMessageInfo, { type: "user" }> {
  return { id, type: "user", text, time: { created: 1 }, ...(metadata ? { metadata } : {}) };
}

type TimelineEvent = Extract<AgentStreamEvent, { type: "timeline" }>;

function timelineItems(events: AgentStreamEvent[]): TimelineEvent[] {
  return events.flatMap((event) => (event.type === "timeline" ? [event] : []));
}

function requireTimestamp(event: TimelineEvent): string {
  if (event.timestamp === undefined) throw new Error("Timeline event is missing its timestamp");
  return event.timestamp;
}

test("reconstructs an interrupted text stream from a snapshot without duplicating replayed content", async () => {
  const timeline = new V2Timeline();
  const part = { assistantMessageID: "assistant-1", type: "text" as const, ordinal: 0 };
  timeline.startPart(part);

  const live = timeline.delta({ ...part, delta: "partial " });
  expect(live?.type).toBe("timeline");

  const snapshot = assistant("assistant-1", [{ type: "text", text: "partial answer" }]);
  const recovered = await collectTimelineSnapshot(timeline, [snapshot]);
  const duplicate = await collectTimelineSnapshot(timeline, [snapshot]);

  expect(timelineItems(recovered).map((event) => event.item)).toEqual([
    { type: "assistant_message", text: "answer", messageId: "assistant-1" },
  ]);
  expect(duplicate).toEqual([]);

  const rows = [live, ...recovered].flatMap((event, index) =>
    event?.type === "timeline"
      ? [{ item: event.item, timestamp: requireTimestamp(event), seq: index + 1, turnId: "turn-1" }]
      : [],
  );
  expect(projectTimelineRows({ rows, mode: "projected" }).map((entry) => entry.item)).toEqual([
    { type: "assistant_message", text: "partial answer", messageId: "assistant-1" },
  ]);
});

test("rejects a changed snapshot prefix and recovers on the next queued snapshot", async () => {
  const timeline = new V2Timeline();
  const part = { assistantMessageID: "assistant-2", type: "text" as const, ordinal: 0 };
  timeline.startPart(part);
  expect(timeline.delta({ ...part, delta: "stable" })?.type).toBe("timeline");

  await expect(
    collectTimelineSnapshot(timeline, [
      assistant("assistant-2", [{ type: "text", text: "changed" }]),
    ]),
  ).rejects.toThrow("OpenCode changed previously emitted message content");

  const recovered = await collectTimelineSnapshot(timeline, [
    assistant("assistant-2", [{ type: "text", text: "stable continuation" }]),
  ]);
  expect(timelineItems(recovered).map((event) => event.item)).toEqual([
    { type: "assistant_message", text: " continuation", messageId: "assistant-2" },
  ]);
});

test("projects user messages, reasoning, and completed tools in snapshot order", async () => {
  const timeline = new V2Timeline();
  const events = await collectTimelineSnapshot(timeline, [
    user("user-1", "Inspect the repository", { paseoClientMessageId: "client-1" }),
    assistant(
      "assistant-3",
      [
        { type: "reasoning", text: "I will inspect it." },
        { type: "text", text: "The repository is ready." },
        {
          type: "tool",
          id: "tool-1",
          name: "shell",
          executed: false,
          state: {
            status: "completed",
            input: { command: "pwd" },
            content: [{ type: "text", text: "/workspace" }],
            metadata: {},
          },
          time: { created: 2, ran: 2, completed: 2 },
        },
      ],
      { created: 2, completed: 3 },
    ),
  ]);

  const items = timelineItems(events).map((event) => event.item);
  expect(items).toEqual([
    {
      type: "user_message",
      text: "Inspect the repository",
      messageId: "user-1",
      clientMessageId: "client-1",
    },
    { type: "reasoning", text: "I will inspect it." },
    { type: "assistant_message", text: "The repository is ready.", messageId: "assistant-3" },
    expect.objectContaining({
      type: "tool_call",
      callId: "tool-1",
      name: "shell",
      status: "completed",
      detail: { type: "shell", command: "pwd", output: "/workspace" },
    }),
  ]);

  const rows = timelineItems(events).map((event, index) => ({
    item: event.item,
    timestamp: requireTimestamp(event),
    seq: index + 1,
    turnId: "turn-1",
  }));
  expect(projectTimelineRows({ rows, mode: "projected" }).map((entry) => entry.item)).toEqual(
    items,
  );
});

test("replays an unfinished tool and emits its completion without replaying settled text", async () => {
  const timeline = new V2Timeline();
  const unfinished = assistant("assistant-4", [
    { type: "text", text: "Running the check." },
    {
      type: "tool",
      id: "tool-2",
      name: "shell",
      executed: false,
      state: {
        status: "running",
        input: { command: "npm test" },
        metadata: {},
      },
      time: { created: 2, ran: 2 },
    },
  ]);
  const first = await collectTimelineSnapshot(timeline, [unfinished]);
  const duplicate = await collectTimelineSnapshot(timeline, [unfinished]);

  expect(timelineItems(first).map((event) => event.item)).toEqual([
    { type: "assistant_message", text: "Running the check.", messageId: "assistant-4" },
    expect.objectContaining({
      type: "tool_call",
      callId: "tool-2",
      status: "running",
      detail: { type: "shell", command: "npm test" },
    }),
  ]);
  expect(duplicate).toEqual([]);

  const completed = assistant(
    "assistant-4",
    [
      { type: "text", text: "Running the check." },
      {
        type: "tool",
        id: "tool-2",
        name: "shell",
        executed: false,
        state: {
          status: "completed",
          input: { command: "npm test" },
          content: [{ type: "text", text: "passed" }],
          metadata: {},
        },
        time: { created: 2, ran: 2, completed: 3 },
      },
    ],
    { created: 2, completed: 3 },
  );
  const completion = await collectTimelineSnapshot(timeline, [completed]);
  expect(timelineItems(completion).map((event) => event.item)).toEqual([
    expect.objectContaining({
      type: "tool_call",
      callId: "tool-2",
      status: "completed",
      detail: { type: "shell", command: "npm test", output: "passed" },
    }),
  ]);
  expect(await collectTimelineSnapshot(timeline, [completed])).toEqual([]);
});
