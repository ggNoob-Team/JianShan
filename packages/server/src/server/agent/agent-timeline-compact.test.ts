import { describe, expect, test } from "vitest";
import { compactTimelineItemForHistory } from "./agent-timeline-compact.js";

const huge = "x".repeat(1024);

describe("compactTimelineItemForHistory", () => {
  test("leaves non-tool timeline items untouched", () => {
    const item = { type: "assistant_message" as const, text: "hello" };

    expect(compactTimelineItemForHistory(item)).toBe(item);
  });

  test("omits shell output while keeping the summary fields", () => {
    const item = {
      type: "tool_call" as const,
      callId: "call-shell",
      name: "bash",
      status: "completed" as const,
      error: null,
      detail: {
        type: "shell" as const,
        command: "cat huge.log",
        cwd: "/tmp/project",
        output: huge,
        exitCode: 0,
      },
    };

    const compact = compactTimelineItemForHistory(item);

    expect(compact).toEqual({
      ...item,
      detail: {
        type: "shell",
        command: "cat huge.log",
        cwd: "/tmp/project",
        exitCode: 0,
      },
      detailOmitted: true,
    });
    expect(item.detail.output).toBe(huge);
  });

  test("omits read, write, edit, search, fetch, plain-text, and unknown bodies", () => {
    const cases = [
      {
        detail: {
          type: "read" as const,
          filePath: "src/a.ts",
          content: huge,
          offset: 10,
          limit: 20,
        },
        expected: { type: "read", filePath: "src/a.ts", offset: 10, limit: 20 },
      },
      {
        detail: { type: "write" as const, filePath: "src/a.ts", content: huge },
        expected: { type: "write", filePath: "src/a.ts" },
      },
      {
        detail: {
          type: "edit" as const,
          filePath: "src/a.ts",
          oldString: huge,
          newString: huge,
          unifiedDiff: huge,
        },
        expected: { type: "edit", filePath: "src/a.ts" },
      },
      {
        detail: {
          type: "search" as const,
          query: "needle",
          toolName: "grep" as const,
          content: huge,
          filePaths: ["src/a.ts"],
          webResults: [{ title: "Result", url: "https://example.com" }],
          annotations: ["note"],
          numFiles: 1,
          numMatches: 2,
          mode: "content" as const,
          truncated: true,
        },
        expected: {
          type: "search",
          query: "needle",
          toolName: "grep",
          numFiles: 1,
          numMatches: 2,
          mode: "content",
          truncated: true,
        },
      },
      {
        detail: {
          type: "fetch" as const,
          url: "https://example.com",
          prompt: "summarize",
          result: huge,
          code: 200,
          codeText: "OK",
          bytes: 1024,
        },
        expected: {
          type: "fetch",
          url: "https://example.com",
          prompt: "summarize",
          code: 200,
          codeText: "OK",
          bytes: 1024,
        },
      },
      {
        detail: {
          type: "sub_agent" as const,
          subAgentType: "review",
          description: "Check",
          log: huge,
        },
        expected: { type: "sub_agent", subAgentType: "review", description: "Check", log: "" },
      },
      {
        detail: {
          type: "worktree_setup" as const,
          worktreePath: "/tmp/worktree",
          branchName: "feat/test",
          log: huge,
          commands: [
            {
              index: 1,
              command: "bun install",
              cwd: "/tmp/worktree",
              log: huge,
              status: "completed" as const,
              exitCode: 0,
            },
          ],
        },
        expected: {
          type: "worktree_setup",
          worktreePath: "/tmp/worktree",
          branchName: "feat/test",
          log: "",
          commands: [],
        },
      },
      {
        detail: {
          type: "plain_text" as const,
          label: "Terminal",
          text: huge,
          icon: "square_terminal" as const,
        },
        expected: { type: "plain_text", label: "Terminal", icon: "square_terminal" },
      },
      {
        detail: { type: "unknown" as const, input: { command: "run" }, output: huge },
        expected: { type: "unknown", input: { command: "run" }, output: null },
      },
    ];

    for (const { detail, expected } of cases) {
      const item = {
        type: "tool_call" as const,
        callId: `call-${detail.type}`,
        name: detail.type,
        status: "completed" as const,
        error: null,
        detail,
      };
      const compact = compactTimelineItemForHistory(item);
      expect(compact).toMatchObject({ detail: expected, detailOmitted: true });
      expect(compact).not.toBe(item);
    }
  });

  test("keeps plan text because approval cards render it immediately", () => {
    const item = {
      type: "tool_call" as const,
      callId: "call-plan",
      name: "plan",
      status: "completed" as const,
      error: null,
      detail: { type: "plan" as const, text: "1. Inspect\n2. Fix" },
    };

    expect(compactTimelineItemForHistory(item)).toBe(item);
  });

  test("omits agent message text while preserving sender and event summary", () => {
    const item = {
      type: "tool_call" as const,
      callId: "call-agent-message",
      name: "agent_message",
      status: "completed" as const,
      error: null,
      agentMessage: {
        event: "message" as const,
        sender: { id: "srv::agent-2", title: "Worker" },
        text: huge,
      },
      detail: { type: "plain_text" as const, text: huge, icon: "bot" as const },
    };

    const compact = compactTimelineItemForHistory(item);

    expect(compact).toMatchObject({
      agentMessage: {
        event: "message",
        sender: { id: "srv::agent-2", title: "Worker" },
        text: "",
      },
      detail: { type: "plain_text", icon: "bot" },
      detailOmitted: true,
    });
  });

  test("keeps a bounded failure preview and marks the full error as omitted", () => {
    const error = { content: `head:${huge}`, exitCode: 1 };
    const item = {
      type: "tool_call" as const,
      callId: "call-failed",
      name: "bash",
      status: "failed" as const,
      error,
      detail: { type: "shell" as const, command: "false", output: huge, exitCode: 1 },
    };

    const compact = compactTimelineItemForHistory(item);

    expect(compact).toMatchObject({
      error: { exitCode: 1, content: expect.stringMatching(/^head:x{507}…$/) },
      detail: { type: "shell", command: "false", exitCode: 1 },
      detailOmitted: true,
    });
    expect(compact.error).not.toBe(error);
    expect(error.content).toBe(`head:${huge}`);
  });

  test("does not mark items that have no heavy bodies", () => {
    const item = {
      type: "tool_call" as const,
      callId: "call-empty",
      name: "read",
      status: "completed" as const,
      error: null,
      detail: { type: "read" as const, filePath: "src/a.ts", offset: 1, limit: 20 },
    };

    expect(compactTimelineItemForHistory(item)).toBe(item);
  });

  test("is idempotent once details are omitted", () => {
    const item = {
      type: "tool_call" as const,
      callId: "call-twice",
      name: "bash",
      status: "failed" as const,
      error: { content: huge },
      detail: { type: "shell" as const, command: "false", output: huge },
    };

    const once = compactTimelineItemForHistory(item);
    expect(compactTimelineItemForHistory(once)).toBe(once);
  });
});
