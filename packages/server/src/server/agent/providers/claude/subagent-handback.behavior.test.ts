import { describe, expect, test } from "vitest";

import {
  isClaudeSubagentHandbackToolName,
  readClaudeSubagentHandback,
} from "./subagent-handback.js";

describe("Claude subagent handback normalization", () => {
  test("recognizes only the handback tool and preserves the streamed report", () => {
    expect(isClaudeSubagentHandbackToolName("SubagentHandback")).toBe(true);
    expect(isClaudeSubagentHandbackToolName("Task")).toBe(false);
    expect(
      readClaudeSubagentHandback({
        type: "tool_use",
        name: "SubagentHandback",
        id: "call-1",
        input: { message: "  Finished the investigation.  " },
      }),
    ).toEqual({ callId: "call-1", report: "  Finished the investigation.  " });
  });

  test("keeps an incomplete or malformed handback hidden from the transcript", () => {
    expect(
      readClaudeSubagentHandback({
        type: "tool_use",
        name: "SubagentHandback",
        id: "call-2",
        input: { message: "   " },
      }),
    ).toEqual({ callId: "call-2", report: null });
    expect(
      readClaudeSubagentHandback({
        type: "tool_use",
        name: "SubagentHandback",
        id: "call-3",
        input: {},
      }),
    ).toEqual({ callId: "call-3", report: null });
    expect(
      readClaudeSubagentHandback({
        type: "tool_result",
        name: "SubagentHandback",
        id: "call-4",
        input: { message: "not a tool call" },
      }),
    ).toBeNull();
  });
});
