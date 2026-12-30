import { describe, expect, it } from "vitest";
import {
  decodeTranscriptArgs,
  extractSystemMessageBody,
  extractUserInputText,
  genericToolStatus,
  parseCreatedSubagent,
  parseManagedSubagentsList,
  parseRawStep,
  parseRawToolCalls,
} from "../subagent-transcript.js";

describe("Antigravity ACP transcript wire helpers", () => {
  it("normalizes valid transcript steps, tool arguments, and subagent markers", () => {
    const step = parseRawStep(
      JSON.stringify({
        type: "tool",
        status: "DONE",
        tool_calls: [{ name: "run_command", args: '{"CommandLine":"ls"}' }],
      }),
    );
    expect(step).toMatchObject({ type: "tool", status: "DONE" });
    expect(parseRawToolCalls(step!)).toEqual([
      { name: "run_command", args: '{"CommandLine":"ls"}' },
    ]);
    expect(decodeTranscriptArgs({ CommandLine: '"ls"' })).toEqual({ CommandLine: "ls" });
    expect(extractUserInputText("<USER_REQUEST>\nhello\n</USER_REQUEST>")).toBe("hello");
    expect(extractSystemMessageBody("content=sender=worker\nbody\n</SYSTEM_MESSAGE>")).toContain(
      "body",
    );
    expect(
      parseCreatedSubagent('Created the following subagent: {"conversationId":"child-1"}'),
    ).toEqual({ conversationId: "child-1" });
    expect(
      parseManagedSubagentsList(
        'You have 1 active subagent(s):\n[{"conversationId":"child-1","state":"running"}]\n',
      ),
    ).toEqual([{ conversationId: "child-1", state: "running" }]);
  });

  it("rejects malformed frames and preserves negative status semantics", () => {
    expect(parseRawStep("not-json")).toBeNull();
    expect(
      parseCreatedSubagent('Created the following subagent: {"conversationId":"../escape"}'),
    ).toBeNull();
    expect(parseManagedSubagentsList("You have 1 active subagent(s):\nnot-json")).toBeNull();
    expect(decodeTranscriptArgs("not-json")).toEqual({});
    expect(genericToolStatus("ERROR")).toBe("failed");
    expect(genericToolStatus("CANCELED")).toBe("canceled");
    expect(genericToolStatus("DONE")).toBe("completed");
  });
});
