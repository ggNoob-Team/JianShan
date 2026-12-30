import { describe, expect, test } from "vitest";

import type { AgentTimelineItem } from "./agent-sdk-types.js";
import { compactTimelineItemForHistory } from "./agent-timeline-compact.js";

const largeText = "x".repeat(1024);

function requireToolCall(item: AgentTimelineItem) {
  if (item.type !== "tool_call") {
    throw new Error(`Expected a tool call, received ${item.type}`);
  }
  return item;
}

describe("compactTimelineItemForHistory upstream boundaries", () => {
  test("retains empty bodies and empty collections instead of marking them omitted", () => {
    const items = [
      {
        type: "tool_call" as const,
        callId: "empty-shell",
        name: "shell",
        status: "completed" as const,
        error: null,
        detail: { type: "shell" as const, command: "true", output: "" },
      },
      {
        type: "tool_call" as const,
        callId: "empty-read",
        name: "read",
        status: "completed" as const,
        error: null,
        detail: { type: "read" as const, filePath: "src/index.ts", content: "" },
      },
      {
        type: "tool_call" as const,
        callId: "empty-write",
        name: "write",
        status: "completed" as const,
        error: null,
        detail: { type: "write" as const, filePath: "src/index.ts", content: "" },
      },
      {
        type: "tool_call" as const,
        callId: "empty-edit",
        name: "edit",
        status: "completed" as const,
        error: null,
        detail: {
          type: "edit" as const,
          filePath: "src/index.ts",
          oldString: "",
          newString: "",
          unifiedDiff: "",
        },
      },
      {
        type: "tool_call" as const,
        callId: "empty-search",
        name: "search",
        status: "completed" as const,
        error: null,
        detail: {
          type: "search" as const,
          query: "needle",
          filePaths: [],
          webResults: [],
          annotations: [],
          content: "",
        },
      },
      {
        type: "tool_call" as const,
        callId: "empty-fetch",
        name: "fetch",
        status: "completed" as const,
        error: null,
        detail: { type: "fetch" as const, url: "https://example.com", result: "" },
      },
      {
        type: "tool_call" as const,
        callId: "empty-worktree",
        name: "worktree",
        status: "completed" as const,
        error: null,
        detail: {
          type: "worktree_setup" as const,
          worktreePath: "/tmp/worktree",
          branchName: "main",
          log: "",
          commands: [],
        },
      },
      {
        type: "tool_call" as const,
        callId: "empty-sub-agent",
        name: "sub-agent",
        status: "completed" as const,
        error: null,
        detail: { type: "sub_agent" as const, log: "", actions: [] },
      },
      {
        type: "tool_call" as const,
        callId: "empty-plain",
        name: "message",
        status: "completed" as const,
        error: null,
        detail: { type: "plain_text" as const, label: "Message", text: "" },
      },
      {
        type: "tool_call" as const,
        callId: "empty-unknown",
        name: "unknown",
        status: "completed" as const,
        error: null,
        detail: { type: "unknown" as const, input: { command: "true" }, output: null },
      },
    ];

    for (const item of items) {
      expect(compactTimelineItemForHistory(item)).toBe(item);
      expect(item).not.toHaveProperty("detailOmitted");
    }
  });

  test("compacts cross-turn MCP tools without losing stable identity or message provenance", () => {
    const previousTurn = {
      type: "tool_call" as const,
      callId: "mcp-call",
      name: "mcp__repo__search",
      status: "completed" as const,
      error: null,
      mcp: { server: "repo", tool: "search" },
      metadata: { turnId: "turn-1", provider: "codex" },
      agentMessage: {
        event: "message" as const,
        sender: { id: "srv::worker", title: "Worker" },
        text: largeText,
      },
      detail: { type: "plain_text" as const, label: "Search result", text: largeText },
    };
    const currentTurn = {
      type: "tool_call" as const,
      callId: "mcp-call",
      name: "mcp__repo__search",
      status: "running" as const,
      error: null,
      mcp: { server: "repo", tool: "search" },
      metadata: { turnId: "turn-2", provider: "codex" },
      detail: { type: "search" as const, query: "timeline", content: largeText },
    };

    const compactPrevious = requireToolCall(compactTimelineItemForHistory(previousTurn));
    const compactCurrent = requireToolCall(compactTimelineItemForHistory(currentTurn));

    expect(compactPrevious).toEqual({
      ...previousTurn,
      agentMessage: {
        event: "message",
        sender: { id: "srv::worker", title: "Worker" },
        text: "",
      },
      detail: { type: "plain_text", label: "Search result" },
      detailOmitted: true,
    });
    expect(compactCurrent).toEqual({
      ...currentTurn,
      detail: { type: "search", query: "timeline" },
      detailOmitted: true,
    });
    expect(compactPrevious).not.toBe(previousTurn);
    expect(compactCurrent).not.toBe(currentTurn);
    expect(previousTurn.detail.text).toBe(largeText);
    expect(currentTurn.detail.content).toBe(largeText);
  });

  test("truncates failed error previews only after the exact 512-character boundary", () => {
    const exactError = { content: "e".repeat(512), exitCode: 1 };
    const overlongError = { content: "e".repeat(513), exitCode: 1 };
    const exactItem = {
      type: "tool_call" as const,
      callId: "failed-exact",
      name: "shell",
      status: "failed" as const,
      error: exactError,
      detail: { type: "shell" as const, command: "false", output: largeText, exitCode: 1 },
    };
    const overlongItem = {
      type: "tool_call" as const,
      callId: "failed-overlong",
      name: "shell",
      status: "failed" as const,
      error: overlongError,
      detail: { type: "shell" as const, command: "false", output: largeText, exitCode: 1 },
    };

    const compactExact = requireToolCall(compactTimelineItemForHistory(exactItem));
    const compactOverlong = requireToolCall(compactTimelineItemForHistory(overlongItem));

    expect(compactExact.error).toBe(exactError);
    expect(compactOverlong.error).toEqual({ content: `${"e".repeat(512)}…`, exitCode: 1 });
    expect(compactOverlong.error).not.toBe(overlongError);
    expect(exactError.content).toHaveLength(512);
    expect(overlongError.content).toHaveLength(513);
    expect(compactExact.detail).toEqual({ type: "shell", command: "false", exitCode: 1 });
    expect(compactOverlong.detail).toEqual({ type: "shell", command: "false", exitCode: 1 });
    expect(compactExact.detailOmitted).toBe(true);
    expect(compactOverlong.detailOmitted).toBe(true);
  });

  test("keeps pre-compacted cross-turn rows immutable and preserves their omitted marker", () => {
    const item = {
      type: "tool_call" as const,
      callId: "already-compacted",
      name: "shell",
      status: "completed" as const,
      error: null,
      metadata: { turnId: "turn-3" },
      detail: { type: "shell" as const, command: "cat output.log", output: largeText },
      detailOmitted: true,
    };

    expect(compactTimelineItemForHistory(item)).toBe(item);
    expect(item.detail.output).toBe(largeText);
    expect(item.metadata).toEqual({ turnId: "turn-3" });
  });
});
