import { describe, expect, test } from "vitest";

import { buildPiLaunch } from "./runtime.js";

describe("Pi runtime launch normalization", () => {
  test("appends protocol, session, model, MCP, extensions, and extra arguments in order", () => {
    expect(
      buildPiLaunch({
        command: ["pi"],
        session: {
          cwd: "/workspace/project",
          protocolMode: "rpc-ui",
          model: "openai/gpt-5",
          thinkingOptionId: "high",
          session: "/tmp/session.jsonl",
          mcpConfigPath: "/tmp/mcp.json",
          extensionPaths: ["/tmp/one.js", "/tmp/two.js"],
          extraArgs: ["--verbose"],
          env: { SESSION_FLAG: "1" },
        },
      }),
    ).toEqual({
      cwd: "/workspace/project",
      argv: [
        "pi",
        "--mode",
        "rpc-ui",
        "--verbose",
        "--model",
        "openai/gpt-5",
        "--thinking",
        "high",
        "--session",
        "/tmp/session.jsonl",
        "--mcp-config",
        "/tmp/mcp.json",
        "--extension",
        "/tmp/one.js",
        "--extension",
        "/tmp/two.js",
      ],
      env: { SESSION_FLAG: "1" },
      model: "openai/gpt-5",
      thinkingOptionId: "high",
      protocolMode: "rpc-ui",
      session: "/tmp/session.jsonl",
      mcpConfigPath: "/tmp/mcp.json",
      extensionPaths: ["/tmp/one.js", "/tmp/two.js"],
      extraArgs: ["--verbose"],
    });
  });

  test("uses a replacement command and does not duplicate an existing mode flag", () => {
    expect(
      buildPiLaunch({
        command: ["pi", "--mode=rpc"],
        runtimeSettings: { command: { mode: "replace", argv: ["custom-pi", "--mode", "rpc"] } },
        session: { cwd: "/workspace/project", noSession: true },
      }),
    ).toMatchObject({
      cwd: "/workspace/project",
      argv: ["custom-pi", "--mode", "rpc", "--no-session"],
      noSession: true,
    });
  });
});
