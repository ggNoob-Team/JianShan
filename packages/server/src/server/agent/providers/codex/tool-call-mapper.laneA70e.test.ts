import { expect, test } from "vitest";

import {
  mapCodexToolCallEnvelope,
  normalizeCommandExecutionCommand,
  splitCodexMcpToolResultImages,
} from "./tool-call-mapper.js";

test("Codex normalizes shell command forms without losing quoted payloads", () => {
  expect(normalizeCommandExecutionCommand(["/bin/zsh", "-lc", "printf 'hello world'"])).toBe(
    "printf 'hello world'",
  );
  expect(
    normalizeCommandExecutionCommand([
      "powershell.exe",
      "-Command",
      'Get-ChildItem "C:\\work space"',
    ]),
  ).toBe('Get-ChildItem "C:\\work space"');
  expect(normalizeCommandExecutionCommand(["echo", 42, "done"])).toBe("echo done");
  expect(normalizeCommandExecutionCommand(["/bin/zsh", "-c", ""])).toBe("/bin/zsh -c");
});

test("Codex splits MCP images into stable placeholders while preserving non-image result data", () => {
  const result = {
    content: [
      { type: "text", text: "before" },
      { type: "image", data: "png-data", mimeType: "image/png" },
      { type: "image", data: "jpeg-data", mimeType: "image/jpeg" },
      { type: "text", text: "after" },
    ],
    metadata: { source: "offline-fixture" },
  };

  expect(splitCodexMcpToolResultImages(result)).toEqual({
    images: [
      { data: "png-data", mimeType: "image/png" },
      { data: "jpeg-data", mimeType: "image/jpeg" },
    ],
    output: {
      content: [
        { type: "text", text: "before" },
        { type: "text", text: "[image]" },
        { type: "text", text: "[image]" },
        { type: "text", text: "after" },
      ],
      metadata: { source: "offline-fixture" },
    },
  });
});

test("Codex envelope mapping preserves tool names, defaults completion, and classifies explicit errors", () => {
  expect(
    mapCodexToolCallEnvelope({ callId: "shell-running", name: "Bash", input: { command: "pwd" } }),
  ).toMatchObject({
    type: "tool_call",
    callId: "shell-running",
    name: "Bash",
    status: "completed",
    error: null,
    detail: { type: "shell", command: "pwd" },
  });

  expect(
    mapCodexToolCallEnvelope({
      callId: "read-failed",
      name: "read_file",
      input: { path: "/tmp/missing.txt" },
      error: { message: "ENOENT" },
    }),
  ).toEqual({
    type: "tool_call",
    callId: "read-failed",
    name: "read_file",
    status: "failed",
    error: { message: "ENOENT" },
    detail: { type: "read", filePath: "/tmp/missing.txt" },
  });

  expect(mapCodexToolCallEnvelope({ callId: "", name: "Bash" })).toEqual(null);
});
