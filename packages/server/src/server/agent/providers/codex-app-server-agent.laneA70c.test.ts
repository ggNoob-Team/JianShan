import { afterEach, expect, test } from "vitest";

import type { AgentSessionConfig } from "../agent-sdk-types.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { CodexAppServerAgentSession } from "./codex-app-server-agent.js";
import {
  createFakeCodexAppServer,
  waitForNextPermission,
  type FakeCodexAppServer,
} from "./codex/test-utils/fake-app-server.js";

const sessions: CodexAppServerAgentSession[] = [];

function createConfig(overrides: Partial<AgentSessionConfig> = {}): AgentSessionConfig {
  return {
    provider: "codex",
    cwd: "/workspace/lane-a70c",
    modeId: "auto",
    model: "gpt-5.4",
    ...overrides,
  };
}

function createSession(appServer: FakeCodexAppServer): CodexAppServerAgentSession {
  const session = new CodexAppServerAgentSession(
    createConfig(),
    null,
    createTestLogger(),
    async () => appServer.child,
  );
  sessions.push(session);
  return session;
}

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.close()));
});

test("Codex carries a denied file approval through a later command and a successful terminal turn", async () => {
  const appServer = createFakeCodexAppServer();
  const session = createSession(appServer);
  const run = session.run("apply the patch and report the result");

  await appServer.waitForTurnStart();
  appServer.startsTurn({ threadId: "thread-1", turnId: "lane-turn-1" });

  const permission = waitForNextPermission(session);
  appServer.requestFileChangeApproval({
    itemId: "patch-approval",
    threadId: "thread-1",
    turnId: "lane-turn-1",
    reason: "The patch changes tracked files",
  });
  const requested = await permission;
  expect(requested.request).toMatchObject({
    provider: "codex",
    name: "CodexFileChange",
    kind: "tool",
    title: "Apply file changes",
    description: "The patch changes tracked files",
    metadata: {
      itemId: "patch-approval",
      threadId: "thread-1",
      turnId: "lane-turn-1",
    },
  });

  await session.respondToPermission(requested.request.id, {
    behavior: "deny",
    message: "Keep the working tree unchanged",
  });
  await expect(appServer.waitForApprovalDecision("patch-approval")).resolves.toEqual({
    decision: "decline",
  });

  appServer.runsLegacyCommand({
    threadId: "thread-1",
    callId: "post-denial-command",
    command: "git status --short",
    output: "",
  });
  appServer.completesCommand({
    threadId: "thread-1",
    callId: "post-denial-command",
    command: "git status --short",
    output: "",
  });
  appServer.says({
    threadId: "thread-1",
    itemId: "lane-assistant",
    text: "Patch denied; working tree unchanged.",
    chunks: ["Patch denied; ", "working tree unchanged."],
  });
  appServer.completeTurn();

  await expect(run).resolves.toMatchObject({
    sessionId: "thread-1",
    finalText: "Patch denied; working tree unchanged.",
    timeline: [
      {
        type: "tool_call",
        callId: "patch-approval",
        name: "apply_patch",
        status: "failed",
      },
      {
        type: "tool_call",
        callId: "post-denial-command",
        name: "shell",
        status: "running",
      },
      {
        type: "tool_call",
        callId: "post-denial-command",
        name: "shell",
        status: "completed",
      },
      { type: "assistant_message", text: "Patch denied; ", messageId: "lane-assistant" },
      { type: "assistant_message", text: "working tree unchanged.", messageId: "lane-assistant" },
    ],
  });
  expect(session.getPendingPermissions()).toEqual([]);
  appServer.assertNoErrors();
});
