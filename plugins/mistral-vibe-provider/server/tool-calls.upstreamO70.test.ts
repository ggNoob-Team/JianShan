import { describe, expect, test } from "vitest";
import type { AcpToolCallContext, AcpToolCallSnapshot } from "@getpaseo/plugin/server/acp";
import { mapToolCall } from "./tool-calls.js";

function snapshot(overrides: Partial<AcpToolCallSnapshot> = {}): AcpToolCallSnapshot {
  return {
    id: "tool-1",
    title: "Run command",
    kind: "execute",
    status: "in_progress",
    input: { command: "echo hello" },
    output: {},
    locations: [],
    ...overrides,
  };
}

function context(overrides: Partial<AcpToolCallContext> = {}): AcpToolCallContext {
  return { sessionId: "session-1", contentUpdated: true, ...overrides };
}

describe("Mistral Vibe ACP tool-call transformer", () => {
  test("accumulates delta content across updates while preserving prior text", () => {
    const first = mapToolCall(
      snapshot({ content: [{ type: "content", content: { type: "text", text: "first" } }] }),
      context(),
    );
    const second = mapToolCall(
      snapshot({ content: [{ type: "content", content: { type: "text", text: " second" } }] }),
      context({ previous: first }),
    );

    expect(first.content).toEqual([{ type: "content", content: { type: "text", text: "first" } }]);
    expect(second.content).toEqual([
      { type: "content", content: { type: "text", text: "first second" } },
    ]);
  });

  test("does not duplicate content when ACP carries the previous content without an update", () => {
    const previous = snapshot({
      content: [{ type: "content", content: { type: "text", text: "stable" } }],
    });
    const next = mapToolCall(
      snapshot({ content: [{ type: "content", content: { type: "text", text: "ignored" } }] }),
      context({ previous, contentUpdated: false }),
    );

    expect(next.content).toEqual(previous.content);
  });

  test("prefers the complete shell transcript on completion and handles stdout/stderr ordering", () => {
    const complete = mapToolCall(
      snapshot({
        status: "completed",
        output: { stdout: "stdout", stderr: "stderr", output: "full transcript" },
        content: [{ type: "content", content: { type: "text", text: "delta" } }],
      }),
      context(),
    );
    const mixed = mapToolCall(snapshot({ output: { stdout: "out", stderr: "err" } }), context());

    expect(complete.content).toEqual([
      { type: "content", content: { type: "text", text: "full transcript" } },
    ]);
    expect(mixed.content).toEqual([
      { type: "content", content: { type: "text", text: "out\nerr" } },
    ]);
  });

  test("leaves non-execute calls and invalid shell outputs unchanged", () => {
    const read = snapshot({ kind: "read", content: undefined, output: { invalid: true } });
    const invalidShell = snapshot({ output: { stdout: 1, stderr: "err" }, content: undefined });

    expect(mapToolCall(read, context())).toEqual(read);
    expect(mapToolCall(invalidShell, context())).toEqual(invalidShell);
  });
});
