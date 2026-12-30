import { afterEach, expect, test } from "vitest";

import type { AgentSessionConfig, AgentStreamEvent } from "../agent-sdk-types.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { CodexAppServerAgentSession } from "./codex-app-server-agent.js";
import {
  createFakeCodexAppServer,
  type FakeCodexAppServer,
} from "./codex/test-utils/fake-app-server.js";

const sessions: CodexAppServerAgentSession[] = [];

function createConfig(overrides: Partial<AgentSessionConfig> = {}): AgentSessionConfig {
  return {
    provider: "codex",
    cwd: "/workspace/lane-a70e",
    modeId: "auto",
    model: "gpt-5.4",
    ...overrides,
  };
}

function createSession(
  appServer: FakeCodexAppServer,
  persistence: { sessionId: string } | null = null,
  purpose?: "history",
): CodexAppServerAgentSession {
  const session = new CodexAppServerAgentSession(
    createConfig(),
    persistence,
    createTestLogger(),
    async () => appServer.child,
    {},
    false,
    false,
    false,
    undefined,
    purpose,
  );
  sessions.push(session);
  return session;
}

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.close()));
});

test("Codex applies public model and thinking selections and classifies invalid modes", async () => {
  const appServer = createFakeCodexAppServer();
  const session = createSession(appServer);

  await session.connect();
  await session.setModel("gpt-5.4");
  await session.setThinkingOption(" xhigh ");
  await session.setMode("full-access");

  await expect(session.getRuntimeInfo()).resolves.toMatchObject({
    provider: "codex",
    model: "gpt-5.4",
    thinkingOptionId: "xhigh",
    modeId: "full-access",
  });
  await expect(session.setMode("not-a-codex-mode")).rejects.toThrow(/Invalid Codex mode/);
  appServer.assertNoErrors();
});

test("Codex history replay preserves heterogeneous item order, timestamps, and failure details", async () => {
  const appServer = createFakeCodexAppServer({
    "thread/read": () => ({
      thread: {
        turns: [
          {
            id: "history-turn",
            items: [
              {
                type: "userMessage",
                id: "history-user",
                content: [{ type: "text", text: "Inspect the failed command" }],
                timestamp: "2026-12-20T10:00:00.000Z",
              },
              {
                type: "reasoning",
                id: "history-reasoning",
                summary: ["Check the repository state"],
                timestamp: "2026-12-20T10:00:01.000Z",
              },
              {
                type: "commandExecution",
                id: "history-command",
                status: "failed",
                command: "git status --short",
                cwd: "/workspace/lane-a70e",
                aggregatedOutput: "fatal: not a repository",
                exitCode: 128,
                error: { message: "command failed" },
                timestamp: "2026-12-20T10:00:02.000Z",
              },
              {
                type: "agentMessage",
                id: "history-assistant",
                text: "The command failed before inspection.",
                timestamp: "2026-12-20T10:00:03.000Z",
              },
              { type: "unrecognizedItem", id: "ignored-history-item" },
            ],
          },
        ],
      },
    }),
  });
  const session = createSession(appServer, { sessionId: "history-thread" }, "history");

  await session.connect();
  const history: AgentStreamEvent[] = [];
  for await (const event of session.streamHistory()) history.push(event);

  expect(history).toEqual([
    {
      type: "timeline",
      provider: "codex",
      timestamp: "2026-12-20T10:00:00.000Z",
      item: {
        type: "user_message",
        text: "Inspect the failed command",
        messageId: "history-user",
      },
    },
    {
      type: "timeline",
      provider: "codex",
      timestamp: "2026-12-20T10:00:01.000Z",
      item: { type: "reasoning", text: "Check the repository state" },
    },
    {
      type: "timeline",
      provider: "codex",
      timestamp: "2026-12-20T10:00:02.000Z",
      item: {
        type: "tool_call",
        callId: "history-command",
        name: "shell",
        status: "failed",
        error: { message: "command failed" },
        detail: {
          type: "shell",
          command: "git status --short",
          cwd: "/workspace/lane-a70e",
          output: "fatal: not a repository",
          exitCode: 128,
        },
      },
    },
    {
      type: "timeline",
      provider: "codex",
      timestamp: "2026-12-20T10:00:03.000Z",
      item: {
        type: "assistant_message",
        text: "The command failed before inspection.",
        messageId: "history-assistant",
      },
    },
  ]);
  appServer.assertNoErrors();
});
