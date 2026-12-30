import { expect, test } from "vitest";

import {
  observeReplaySubagents,
  parseClaudeSubagentMeta,
  type ClaudeReplayEntry,
  type ClaudeReplayParentFacts,
} from "./replay-source.js";

const parent: ClaudeReplayParentFacts = {
  toolCalls: new Map([
    ["task-tool", { title: "general-purpose", description: "Inspect the fixture" }],
  ]),
  linksByAgentId: new Map([["legacy-agent", { toolCallId: "task-tool" }]]),
  outcomesByToolCallId: new Map(),
};

async function* entries(values: ClaudeReplayEntry[]): AsyncGenerator<ClaudeReplayEntry> {
  for (const value of values) yield value;
}

test("replay restores legacy-linked children, selects latest metadata, and marks delivered handbacks complete", async () => {
  const result = await observeReplaySubagents({
    subagents: [
      {
        agentId: "legacy-agent",
        meta: { finished: true, description: "sidecar description" },
        entries: entries([
          {
            type: "assistant",
            timestamp: "2026-12-29T00:00:00Z",
            effort: "low",
            message: {
              model: "claude-opus-5",
              usage: { input_tokens: 2, output_tokens: 3 },
              content: [{ type: "tool_use", name: "SubagentHandback", id: "handback-1" }],
            },
          },
          {
            type: "user",
            timestamp: "2026-12-29T00:00:01Z",
            message: {
              content: [{ type: "tool_result", tool_use_id: "handback-1", is_error: false }],
            },
          },
        ]),
      },
    ],
    parent,
    convertEntry: async () => [],
  });

  expect(result.restored).toEqual([
    {
      taskId: "legacy-agent",
      id: "task-tool",
      presentation: {
        title: "general-purpose",
        model: "claude-opus-5",
        effort: "low",
        usage: { totalTokens: 5 },
      },
    },
  ]);
  const declaration = result.observations.find((observation) => observation.kind === "declared");
  expect(declaration).toMatchObject({
    kind: "declared",
    id: "task-tool",
    title: "general-purpose",
  });
  expect(result.observations.at(-1)).toMatchObject({
    kind: "status",
    id: "task-tool",
    status: "completed",
  });
  expect(parseClaudeSubagentMeta('{"agentType":"Explore","toolUseId":42}')).toMatchObject({
    agentType: "Explore",
  });
});

test("replay cancellation wins over a normal assistant completion and preserves converted timeline timestamps", async () => {
  const result = await observeReplaySubagents({
    subagents: [
      {
        agentId: "child-1",
        meta: { toolUseId: "task-tool" },
        entries: entries([
          {
            type: "assistant",
            timestamp: "2026-12-29T00:00:02Z",
            message: { model: "claude-sonnet-5", content: [{ type: "text", text: "partial" }] },
          },
          {
            type: "user",
            timestamp: "2026-12-29T00:00:03Z",
            message: { content: "[Request interrupted by user]" },
          },
        ]),
      },
    ],
    parent,
    convertEntry: () => [{ type: "reasoning", text: "partial reasoning" }],
  });

  expect(result.observations.find((observation) => observation.kind === "timeline")).toMatchObject({
    kind: "timeline",
    id: "task-tool",
    item: { type: "reasoning", text: "partial reasoning" },
  });
  expect(result.observations.find((observation) => observation.kind === "status")).toMatchObject({
    kind: "status",
    id: "task-tool",
    status: "canceled",
  });
});

test("replay closes an async transcript iterator when timeline conversion fails", async () => {
  let closed = false;
  async function* failingEntries(): AsyncGenerator<ClaudeReplayEntry> {
    try {
      yield { type: "assistant", message: { model: "claude-opus-5" } };
      yield { type: "assistant", message: { model: "claude-sonnet-5" } };
    } finally {
      closed = true;
    }
  }

  await expect(
    observeReplaySubagents({
      subagents: [
        { agentId: "child-1", meta: { toolUseId: "task-tool" }, entries: failingEntries() },
      ],
      parent,
      convertEntry: () => {
        throw new Error("timeline conversion failed");
      },
    }),
  ).rejects.toThrow("timeline conversion failed");
  expect(closed).toBe(true);
});
