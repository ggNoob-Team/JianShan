import { expect, test } from "vitest";

import { deriveOpencodeToolDetail } from "./tool-call-detail-parser.js";

test("parses valid shell lifecycles and falls back to unknown detail for malformed input", () => {
  expect(
    deriveOpencodeToolDetail("bash", { command: "echo ok" }, { output: "ok", exitCode: 0 }),
  ).toEqual({
    type: "shell",
    command: "echo ok",
    output: "ok",
    exitCode: 0,
  });
  expect(deriveOpencodeToolDetail("bash", { command: 42 }, { output: "ignored" })).toEqual({
    type: "unknown",
    input: { command: 42 },
    output: { output: "ignored" },
  });
});

test("normalizes OpenCode patch directives into a unified diff for add, update, and delete", () => {
  const patch = [
    "*** Begin Patch",
    "*** Add File: src/new.ts",
    "+export const value = 1;",
    "*** Update File: src/existing.ts",
    "@@",
    "-old",
    "+new",
    "*** Delete File: src/old.ts",
    "*** End Patch",
  ].join("\n");
  expect(deriveOpencodeToolDetail("patch", { patchText: patch }, null)).toEqual({
    type: "edit",
    filePath: "src/new.ts",
    oldString: undefined,
    newString: undefined,
    unifiedDiff: [
      "diff --git a/src/new.ts b/src/new.ts",
      "--- /dev/null",
      "+++ b/src/new.ts",
      "+export const value = 1;",
      "",
      "diff --git a/src/existing.ts b/src/existing.ts",
      "--- a/src/existing.ts",
      "+++ b/src/existing.ts",
      "@@",
      "-old",
      "+new",
      "",
      "diff --git a/src/old.ts b/src/old.ts",
      "--- a/src/old.ts",
      "+++ /dev/null",
    ].join("\n"),
  });
});

test("extracts task subagent identity and child session ids across output shapes", () => {
  expect(
    deriveOpencodeToolDetail(
      "task",
      { subagent_type: " Explore ", description: "  inspect   source  " },
      { text: "started task_id: ses_ABC123" },
    ),
  ).toEqual({
    type: "sub_agent",
    subAgentType: "Explore",
    description: "inspect source",
    childSessionId: "ses_ABC123",
    log: "",
    actions: [],
  });
  expect(
    deriveOpencodeToolDetail("task", { description: "Review" }, null, {
      sessionId: "ses_METADATA",
    }),
  ).toEqual({
    type: "sub_agent",
    description: "Review",
    childSessionId: "ses_METADATA",
    log: "",
    actions: [],
  });
});

test("parses search outputs from both structured and plain-text OpenCode forms", () => {
  expect(
    deriveOpencodeToolDetail("grep", { pattern: "needle", path: "src" }, "one match\ntwo match"),
  ).toEqual({
    type: "search",
    query: "needle",
    toolName: "grep",
    content: "one match\ntwo match",
    numFiles: 0,
  });
  expect(
    deriveOpencodeToolDetail(
      "glob",
      { pattern: "src/**/*.ts" },
      { files: ["src/a.ts", "src/b.ts"], numFiles: 2 },
    ),
  ).toMatchObject({ type: "search", query: "src/**/*.ts", toolName: "glob" });
});

test("keeps write/read/edit details useful across valid and empty results", () => {
  expect(
    deriveOpencodeToolDetail("read", { path: "src/a.ts" }, { content: "alpha\nbeta" }),
  ).toEqual({ type: "read", filePath: "src/a.ts", content: "alpha\nbeta" });
  expect(
    deriveOpencodeToolDetail(
      "edit",
      { path: "src/a.ts", oldString: "old", newString: "new" },
      "ok",
    ),
  ).toEqual({
    type: "edit",
    filePath: "src/a.ts",
    oldString: "old",
    newString: "new",
    unifiedDiff: undefined,
  });
  expect(
    deriveOpencodeToolDetail("write_file", { path: "src/a.ts", content: "new" }, null),
  ).toEqual({ type: "write", filePath: "src/a.ts", content: "new" });
});

test("maps skill cards and unknown or null lifecycle payloads without throwing", () => {
  expect(
    deriveOpencodeToolDetail("skill", { name: "review" }, { output: "Review loaded" }),
  ).toEqual({ type: "plain_text", label: "review", icon: "sparkles", text: "Review loaded" });
  expect(deriveOpencodeToolDetail("skill", { name: "  " }, null)).toEqual({
    type: "unknown",
    input: { name: "  " },
    output: null,
  });
  expect(deriveOpencodeToolDetail("future_tool", null, undefined)).toEqual({
    type: "unknown",
    input: null,
    output: null,
  });
});
