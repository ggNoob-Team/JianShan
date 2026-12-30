import { writeFile } from "node:fs/promises";
import path from "node:path";
import { createTempDir, removeTempDir } from "../../../../../test-utils/temp-dir.js";
import { describe, expect, it } from "vitest";
import { readClaudeWorkflowResultFile } from "./workflow-output.js";
import {
  observeReplayWorkflows,
  type ClaudeWorkflowParentEntry,
} from "./workflow-replay-source.js";

const RUN_ID = "wf_upstream-k70-lifecycle";
const TOOL_ID = "tool_upstream_k70_workflow";

function parentEntries(): ClaudeWorkflowParentEntry[] {
  return [
    {
      message: {
        content: [{ type: "tool_use", id: TOOL_ID, name: "Workflow", input: {} }],
      },
    },
    {
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: TOOL_ID,
            content: `Workflow launched in background.\nRun ID: ${RUN_ID}`,
          },
        ],
      },
    },
  ];
}

describe("Claude upstream workflow lifecycle replay", () => {
  it("terminalizes a persisted canceled workflow and preserves normalized completion time", async () => {
    const observations = await observeReplayWorkflows({
      workflows: [
        {
          runId: RUN_ID,
          timestamp: "2027-01-01T01:02:03.456Z",
          summary: "Background audit",
          workflowName: "audit",
          status: "cancelled",
          totalTokens: 77,
        },
      ],
      parentEntries: parentEntries(),
    });

    expect(observations).toEqual([
      {
        kind: "declared",
        id: TOOL_ID,
        toolCallId: TOOL_ID,
        title: "Workflow",
        description: "Background audit",
      },
      {
        kind: "timeline",
        id: TOOL_ID,
        item: { type: "user_message", text: "Background audit" },
      },
      {
        kind: "subtitle",
        id: TOOL_ID,
        subtitle: "Workflow · 77 tokens",
        timestamp: "2027-01-01T01:02:03.456Z",
      },
      {
        kind: "status",
        id: TOOL_ID,
        status: "canceled",
        timestamp: "2027-01-01T01:02:03.456Z",
      },
    ]);
  });

  it("replays transcript entries before appending a distinct structured workflow result", async () => {
    const observations = await observeReplayWorkflows({
      workflows: [
        { runId: RUN_ID, summary: "Build report", status: "completed", result: { answer: 42 } },
      ],
      parentEntries: parentEntries(),
      entriesByRunId: new Map([
        [
          RUN_ID,
          [
            {
              type: "assistant",
              timestamp: "2027-01-02T00:00:00Z",
              message: { content: "working" },
            },
          ],
        ],
      ]),
      convertEntry: (entry) =>
        entry.type === "assistant" ? [{ type: "assistant_message", text: "working" }] : [],
    });

    expect(observations).toEqual([
      {
        kind: "declared",
        id: TOOL_ID,
        toolCallId: TOOL_ID,
        title: "Workflow",
        description: "Build report",
      },
      {
        kind: "timeline",
        id: TOOL_ID,
        item: { type: "user_message", text: "Build report" },
      },
      {
        kind: "timeline",
        id: TOOL_ID,
        item: { type: "assistant_message", text: "working" },
        timestamp: "2027-01-02T00:00:00Z",
      },
      {
        kind: "timeline",
        id: TOOL_ID,
        item: { type: "assistant_message", text: "42" },
      },
      { kind: "subtitle", id: TOOL_ID, subtitle: "Workflow" },
      { kind: "status", id: TOOL_ID, status: "completed" },
    ]);
  });

  it("reads a nested workflow result from an isolated temporary file", async () => {
    const root = await createTempDir("claude-upstream-workflow-");
    const output = path.join(root, "workflow.output.json");
    try {
      await writeFile(output, JSON.stringify({ result: { report: { value: "complete" } } }));
      expect(readClaudeWorkflowResultFile(output)).toBe("complete");
    } finally {
      await removeTempDir(root);
    }
  });
});
