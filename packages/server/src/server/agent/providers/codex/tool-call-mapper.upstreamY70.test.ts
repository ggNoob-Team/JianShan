import { expect, test } from "vitest";

import {
  commandExitMessage,
  fileChangesToPreview,
  mapCodexToolCallFromThreadItem,
} from "./tool-call-mapper.js";

test("upstream Codex mapper preserves command exit diagnostics and null-safe invalid calls", () => {
  expect(commandExitMessage(0)).toBe("Command exited with code 0");
  expect(commandExitMessage(2)).toBe("Command exited with code 2");
  expect(commandExitMessage(null)).toBeNull();
  expect(
    mapCodexToolCallFromThreadItem({
      type: "commandExecution",
      id: "failed-command",
      status: "failed",
      command: "false",
      exitCode: 2,
      cwd: "/workspace",
    }),
  ).toMatchObject({
    callId: "failed-command",
    status: "failed",
    error: { message: "Command exited with code 2" },
    detail: { type: "shell", command: "false", exitCode: 2 },
  });
  expect(mapCodexToolCallFromThreadItem({ type: "unknown", id: "ignored" })).toBeNull();
});

test("upstream Codex mapper composes multi-file patches and reports structured web-search results", () => {
  const preview = fileChangesToPreview([
    { path: "src/a.ts", kind: "modify", diff: "@@\n-old\n+new" },
    { path: "src/b.ts", kind: "delete", diff: "removed" },
  ]);
  expect(preview.filePath).toBe("src/a.ts");
  expect(preview.unifiedDiff).toContain("src/a.ts");
  expect(preview.unifiedDiff).toContain("src/b.ts");

  expect(
    mapCodexToolCallFromThreadItem({
      type: "webSearch",
      id: "search-1",
      status: "completed",
      query: "Codex protocol",
      action: { query: "Codex protocol" },
      results: [{ title: "fixture result", url: "https://fixture.invalid" }],
    }),
  ).toMatchObject({
    callId: "search-1",
    name: "web_search",
    status: "completed",
    detail: { type: "search", query: "Codex protocol", toolName: "web_search" },
  });
});
