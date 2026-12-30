import { describe, expect, test } from "vitest";

import { createPiExtensionHost } from "../index.js";
import type { PiToolResult } from "../../tool-call-mapper.js";

function mapCall(input: {
  callId: string;
  args: unknown;
  status: "running" | "completed" | "failed";
  result?: PiToolResult;
}) {
  const host = createPiExtensionHost();
  try {
    return host.mapToolCall({
      callId: input.callId,
      toolName: "subagent",
      args: input.args,
      status: input.status,
      result: input.result ?? null,
    });
  } finally {
    host.close();
  }
}

describe("pi-subagents upstream AQ70 Wave238", () => {
  test("rejects malformed and action-only calls without creating child lifecycle rows", () => {
    expect(
      mapCall({ callId: "invalid", args: { agent: "", task: "" }, status: "running" }),
    ).toBeUndefined();
    expect(
      mapCall({
        callId: "management",
        args: { action: "list", message: "not a spawn" },
        status: "completed",
        result: { details: { mode: "management", results: [] } },
      }),
    ).toBeUndefined();
    expect(
      mapCall({ callId: "bad-shape", args: "not-an-object", status: "completed" }),
    ).toBeUndefined();
  });

  test("finishes a failed asynchronous spawn with no result rows", () => {
    expect(
      mapCall({
        callId: "failed-empty",
        args: { agent: "scout", task: "Inspect", async: true },
        status: "failed",
        result: { details: { mode: "single", asyncId: "run-failed", results: [] } },
      })?.subagents,
    ).toEqual([
      expect.objectContaining({
        id: "failed-empty",
        title: "scout",
        status: "failed",
      }),
    ]);
  });

  test("maps indexed foreground rows to stable child IDs and reuses a session file once", () => {
    const host = createPiExtensionHost();
    try {
      const first = host.mapToolCall({
        callId: "parallel",
        toolName: "subagent",
        args: { agent: "reviewer", task: "Review" },
        status: "completed",
        result: {
          details: {
            mode: "single",
            results: [
              { index: 2, agent: "reviewer-a", success: true, sessionFile: "/offline/a.jsonl" },
              { index: 5, agent: "reviewer-b", exitCode: 1, sessionFile: "/offline/b.jsonl" },
            ],
          },
        },
      });
      expect(first?.subagents).toEqual([
        expect.objectContaining({ id: "parallel:2", status: "completed" }),
        expect.objectContaining({ id: "parallel:5", status: "failed" }),
      ]);
      expect(first?.childSessions).toEqual([
        { id: "parallel:2", file: "/offline/a.jsonl" },
        { id: "parallel:5", file: "/offline/b.jsonl" },
      ]);

      const replay = host.mapToolCall({
        callId: "parallel",
        toolName: "subagent",
        args: { agent: "reviewer", task: "Review" },
        status: "completed",
        result: {
          details: {
            mode: "single",
            results: [
              { index: 2, agent: "reviewer-a", success: true, sessionFile: "/offline/a.jsonl" },
              { index: 5, agent: "reviewer-b", exitCode: 1, sessionFile: "/offline/b.jsonl" },
            ],
          },
        },
      });
      expect(replay?.childSessions).toEqual([]);
    } finally {
      host.close();
    }
  });

  test("ignores unknown completion notices and malformed async status without losing the host", () => {
    const host = createPiExtensionHost();
    try {
      expect(
        host.mapCustomMessage({
          role: "custom",
          customType: "subagent-notify",
          content: "Background task started: **scout**",
        }),
      ).toBeUndefined();
    } finally {
      host.close();
    }
  });
});
