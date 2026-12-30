import { expect, test } from "vitest";

import { mapOmpToolDetail } from "./tool-call-mapper.js";
import { parseToolArgs, parseToolResult } from "./tool-call-detail.js";

test("maps a streaming shell call consistently from running to completed output", () => {
  const call = parseToolArgs("bash", { command: "printf ready" }, "Inspect workspace");

  expect(mapOmpToolDetail(call, null)).toEqual({
    type: "shell",
    command: "printf ready",
    output: undefined,
    exitCode: undefined,
  });
  expect(mapOmpToolDetail(call, parseToolResult({ output: "ready", exitCode: 0 }))).toEqual({
    type: "shell",
    command: "printf ready",
    output: "ready",
    exitCode: 0,
  });
});

test("preserves a failed shell result and maps a retry as a fresh successful detail", () => {
  const call = parseToolArgs("bash", { command: "npm test" });

  expect(
    mapOmpToolDetail(
      call,
      parseToolResult({
        output: "failed: missing dependency",
        exitCode: 127,
        details: { error: { message: "command not found" } },
      }),
    ),
  ).toEqual({
    type: "shell",
    command: "npm test",
    output: "failed: missing dependency",
    exitCode: 127,
  });
  expect(mapOmpToolDetail(call, parseToolResult({ stdout: "tests passed", code: 0 }))).toEqual({
    type: "shell",
    command: "npm test",
    output: "tests passed",
    exitCode: 0,
  });
});

test("deduplicates valid web-search sources and ignores malformed URLs", () => {
  const detail = mapOmpToolDetail(
    parseToolArgs("web_search", { query: "Paseo" }),
    parseToolResult({
      content: [{ type: "text", text: "Search summary" }],
      details: {
        response: {
          sources: [
            { url: "https://example.com/a", title: " A " },
            { url: "https://example.com/a", title: "duplicate" },
            { url: "file:///tmp/private", title: "private" },
            { url: "https://example.com/b", title: "" },
            { url: 42, title: "not a URL" },
          ],
        },
      },
    }),
  );

  expect(detail).toEqual({
    type: "search",
    query: "Paseo",
    toolName: "web_search",
    content: "Search summary",
    webResults: [
      { title: "A", url: "https://example.com/a" },
      { title: "https://example.com/b", url: "https://example.com/b" },
    ],
  });
});

test("recovers readable question detail from malformed HTML using structured answers", () => {
  const detail = mapOmpToolDetail(
    parseToolArgs("ask", {
      question: "Choose a strategy",
      html: "<form><broken",
    }),
    parseToolResult({
      content: [{ type: "text", text: "fallback response" }],
      details: {
        results: [
          { question: "Strategy", selectedOptions: ["Narrow fix", "Tests"], customInput: "" },
          { question: "Empty", selectedOptions: [], customInput: "" },
        ],
      },
    }),
  );

  expect(detail).toEqual({
    type: "plain_text",
    label: "Choose a strategy",
    text: "Strategy\nNarrow fix, Tests\n\nEmpty\nNo selection",
  });
});

test("keeps bridged MCP input opaque and extracts task child-session recovery metadata", () => {
  expect(
    mapOmpToolDetail(
      parseToolArgs("workspace_search", { query: "timeline" }),
      parseToolResult({ output: "raw bridge result" }),
      { toolCallId: "mcp-1", bridgedTool: { server: "workspace", tool: "search" } },
    ),
  ).toEqual({
    type: "unknown",
    input: { query: "timeline" },
    output: { output: "raw bridge result" },
  });
  expect(
    mapOmpToolDetail(
      parseToolArgs("task", {
        tasks: [{ name: "Review", task: "# Target src/app.ts\nInspect the parser" }],
      }),
      parseToolResult({
        content: [{ type: "text", text: "started\nsession file: /tmp/review.jsonl" }],
      }),
    ),
  ).toEqual({
    type: "sub_agent",
    subAgentType: "Review",
    description: "src/app.ts",
    childSessionId: "/tmp/review.jsonl",
    log: "",
  });
});

test("handles malformed replay arguments and null results without throwing", () => {
  const unknown = mapOmpToolDetail(
    parseToolArgs("future_tool", { unexpected: [1, true] }),
    parseToolResult({ notAValidResult: Symbol("ignored") }),
  );
  expect(unknown).toEqual({
    type: "unknown",
    input: { unexpected: [1, true] },
    output: { notAValidResult: expect.any(Symbol) },
  });

  expect(mapOmpToolDetail(parseToolArgs("read", { path: "https://example.com" }), null)).toEqual({
    type: "fetch",
    url: "https://example.com",
    result: undefined,
  });
  expect(
    mapOmpToolDetail(parseToolArgs("write", { path: "xd://lsp", content: "not-json" }), null),
  ).toEqual({
    type: "plain_text",
    label: "lsp",
    text: undefined,
  });
});
