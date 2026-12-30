import type { AcpToolCallSnapshot } from "@getpaseo/plugin/server/acp";
import { describe, expect, it } from "vitest";
import { mapToolCall, mapToolCallTimeline, mapTranscriptToolDetail } from "../tool-calls.js";

function call(input: Partial<AcpToolCallSnapshot>): AcpToolCallSnapshot {
  return {
    id: "call-1",
    name: "run_command",
    title: "run_command",
    status: "completed",
    input: { CommandLine: "ls" },
    output: { output: "files", exit_code: 0 },
    locations: [],
    ...input,
  };
}

describe("Antigravity ACP timeline helpers", () => {
  it("maps transcript shell, read, write, and subagent details", () => {
    expect(
      mapTranscriptToolDetail(
        "run_command",
        { CommandLine: "ls" },
        "Command exited with code 0.\nCommand output:\nfiles",
      ),
    ).toMatchObject({ type: "shell", command: "ls", output: "files", exitCode: 0 });
    expect(
      mapTranscriptToolDetail(
        "read_file",
        { Path: "/repo/a.ts", StartLine: 2, EndLine: 4 },
        "const a = 1",
      ),
    ).toMatchObject({
      type: "read",
      filePath: "/repo/a.ts",
      offset: 2,
      limit: 3,
      content: "const a = 1",
    });
    expect(
      mapTranscriptToolDetail("write_file", { Path: "/repo/a.ts", Content: "new" }),
    ).toMatchObject({ type: "write", filePath: "/repo/a.ts", content: "new" });
    expect(
      mapTranscriptToolDetail(
        "invoke_subagent",
        { Role: "researcher", Prompt: "Inspect" },
        "child-1",
      ),
    ).toMatchObject({ type: "plain_text", icon: "bot", text: expect.stringContaining("Inspect") });
  });

  it("maps ACP tool calls and update steps while preserving failed calls", () => {
    expect(
      mapToolCall(call({ name: "run_command" }), { sessionId: "session-1", mcpServerNames: [] }),
    ).toMatchObject({
      detail: { type: "shell", command: "ls" },
    });
    expect(
      mapToolCall(
        call({
          name: "invoke_subagent",
          input: { Role: "worker", Prompt: "Inspect" },
          output: "child",
        }),
        { sessionId: "session-1", mcpServerNames: [] },
      ),
    ).toMatchObject({ detail: { type: "plain_text", text: expect.stringContaining("Inspect") } });
    expect(
      mapToolCallTimeline(
        call({
          name: "update_steps",
          status: "completed",
          input: { steps: [{ title: "Inspect", status: "done" }] },
        }),
        { sessionId: "session-1", mcpServerNames: [] },
      )?.items,
    ).toEqual([expect.objectContaining({ type: "todo" })]);
    expect(
      mapToolCallTimeline(call({ name: "update_steps", status: "failed" }), {
        sessionId: "session-1",
        mcpServerNames: [],
      }),
    ).toBeUndefined();
  });
});
