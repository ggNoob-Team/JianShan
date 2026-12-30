import { describe, expect, test } from "vitest";

import { mapCodexToolCallFromThreadItem } from "./tool-call-mapper.js";

function mapped(item: unknown) {
  const result = mapCodexToolCallFromThreadItem(item, { cwd: "/workspace/lane-y70g" });
  if (result === null) {
    throw new Error("Expected Codex tool call mapping");
  }
  return result;
}

describe("Codex dynamic tool and protocol-shape mapping", () => {
  test("keeps arbitrary MCP tools addressable and preserves structured results", () => {
    expect(
      mapped({
        type: "mcpToolCall",
        id: "dynamic-weather",
        status: "completed",
        server: "weather_fixture",
        tool: "forecast_v2",
        arguments: { city: "Shanghai", days: 3 },
        result: {
          structuredContent: { temperature: 23, unit: "C" },
          content: [{ type: "text", text: "sunny" }],
        },
      }),
    ).toMatchObject({
      type: "tool_call",
      callId: "dynamic-weather",
      name: "weather_fixture.forecast_v2",
      status: "completed",
      error: null,
      detail: {
        type: "unknown",
        input: { city: "Shanghai", days: 3 },
        output: {
          structuredContent: { temperature: 23, unit: "C" },
          content: [{ type: "text", text: "sunny" }],
        },
      },
    });
  });

  test("normalizes incomplete and failed dynamic tool states without inventing a success", () => {
    expect(
      mapped({
        type: "mcpToolCall",
        id: "dynamic-running",
        status: "inProgress",
        tool: "custom_action",
        arguments: { value: 7 },
        result: null,
      }),
    ).toMatchObject({
      callId: "dynamic-running",
      name: "custom_action",
      status: "running",
      error: null,
      detail: { type: "unknown", input: { value: 7 }, output: null },
    });
    expect(
      mapped({
        type: "mcpToolCall",
        id: "dynamic-failed",
        status: "failed",
        server: "fixture",
        tool: "custom_action",
        arguments: { value: 7 },
        result: { partial: true },
        error: { code: "E_FIXTURE", message: "rejected" },
      }),
    ).toMatchObject({
      type: "tool_call",
      callId: "dynamic-failed",
      name: "fixture.custom_action",
      status: "failed",
      error: { code: "E_FIXTURE", message: "rejected" },
      detail: { type: "unknown", input: { value: 7 }, output: { partial: true } },
    });
  });

  test("accepts object and alias file-change payloads while retaining relative paths", () => {
    expect(
      mapped({
        type: "fileChange",
        id: "object-file-change",
        status: "completed",
        changes: {
          "src/new.ts": { kind: "add", content: "export const value = 1;\n" },
          "src/old.ts": { type: "delete", newString: "removed\n" },
        },
      }),
    ).toMatchObject({
      callId: "object-file-change",
      name: "apply_patch",
      status: "completed",
      detail: {
        type: "edit",
        filePath: "src/new.ts",
      },
    });
    expect(
      mapped({
        type: "fileChange",
        id: "alias-file-change",
        status: "completed",
        changes: [
          { file_path: "/workspace/lane-y70g/src/alias.ts", kind: "modify", diff: "@@\n-a\n+b" },
        ],
      }),
    ).toMatchObject({
      callId: "alias-file-change",
      detail: { type: "edit", filePath: "src/alias.ts", unifiedDiff: "@@\n-a\n+b" },
    });
  });
});
