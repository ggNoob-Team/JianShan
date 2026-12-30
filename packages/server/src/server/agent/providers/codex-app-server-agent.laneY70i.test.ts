import { afterEach, expect, test } from "vitest";

import type { AgentSessionConfig, AgentStreamEvent } from "../agent-sdk-types.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { CodexAppServerAgentSession } from "./codex-app-server-agent.js";
import {
  createFakeCodexAppServer,
  waitForNextPermission,
  type FakeCodexAppServer,
} from "./codex/test-utils/fake-app-server.js";

const sessions: CodexAppServerAgentSession[] = [];

function createSession(appServer: FakeCodexAppServer): CodexAppServerAgentSession {
  const session = new CodexAppServerAgentSession(
    {
      provider: "codex",
      cwd: "/workspace/lane-y70i",
      modeId: "auto",
      model: "gpt-5.4",
    } satisfies AgentSessionConfig,
    null,
    createTestLogger(),
    async () => appServer.child,
  );
  sessions.push(session);
  return session;
}

async function settleTurnStart(appServer: FakeCodexAppServer, turnId: string): Promise<void> {
  await appServer.waitForTurnStart();
  await new Promise<void>((resolve) => setImmediate(resolve));
  appServer.startsTurn({ threadId: "thread-1", turnId });
}

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.close()));
});

test("Codex continues across turns after model, thinking, and mode changes", async () => {
  const appServer = createFakeCodexAppServer();
  const session = createSession(appServer);
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));

  const first = session.run("inspect the existing implementation");
  await settleTurnStart(appServer, "turn-first");
  appServer.says({
    threadId: "thread-1",
    itemId: "answer-first",
    text: "Initial inspection complete.",
  });
  appServer.completeTurn();
  await expect(first).resolves.toMatchObject({
    sessionId: "thread-1",
    finalText: "Initial inspection complete.",
  });

  await session.setModel("gpt-5.4");
  await session.setThinkingOption(" xhigh ");
  await session.setMode("full-access");
  await expect(session.getRuntimeInfo()).resolves.toMatchObject({
    provider: "codex",
    model: "gpt-5.4",
    thinkingOptionId: "xhigh",
    modeId: "full-access",
  });

  const second = session.run("apply the reviewed change");
  await settleTurnStart(appServer, "turn-second");
  appServer.says({
    threadId: "thread-1",
    itemId: "answer-second",
    text: "Change applied and verified.",
  });
  appServer.completeTurn();
  await expect(second).resolves.toMatchObject({
    sessionId: "thread-1",
    finalText: "Change applied and verified.",
    timeline: [
      {
        type: "assistant_message",
        text: "Change applied and verified.",
        messageId: "answer-second",
      },
    ],
  });

  expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(2);
  expect(appServer.requests().filter((request) => request.method === "turn/start")).toHaveLength(2);
  expect(session.getPendingPermissions()).toEqual([]);
  appServer.assertNoErrors();
});

test("Codex denies an approval, cleans pending state, and reuses the session for a later turn", async () => {
  const appServer = createFakeCodexAppServer();
  const session = createSession(appServer);

  const first = session.run("run the guarded command");
  await settleTurnStart(appServer, "turn-approval");
  const permission = waitForNextPermission(session);
  appServer.requestCommandApproval({
    itemId: "guarded-command",
    threadId: "thread-1",
    turnId: "turn-approval",
    command: "rm -rf /tmp/fixture",
    cwd: "/workspace/lane-y70i",
    reason: "The command removes the fixture output",
  });
  const requested = await permission;
  expect(requested.request).toMatchObject({
    id: "permission-guarded-command",
    provider: "codex",
    name: "CodexBash",
    kind: "tool",
    metadata: { itemId: "guarded-command", turnId: "turn-approval" },
  });
  await session.respondToPermission(requested.request.id, {
    behavior: "deny",
    message: "Keep the fixture output",
  });
  await expect(appServer.waitForCommandApprovalDecision("guarded-command")).resolves.toEqual({
    decision: "decline",
  });
  appServer.completeTurn({ status: "interrupted" });
  await expect(first).resolves.toMatchObject({ sessionId: "thread-1", finalText: "" });
  expect(session.getPendingPermissions()).toEqual([]);

  const recovered = session.run("continue after approval denial");
  await settleTurnStart(appServer, "turn-recovered");
  appServer.says({ threadId: "thread-1", itemId: "recovered-answer", text: "Recovered cleanly." });
  appServer.completeTurn();
  await expect(recovered).resolves.toMatchObject({
    finalText: "Recovered cleanly.",
    timeline: [
      { type: "assistant_message", text: "Recovered cleanly.", messageId: "recovered-answer" },
    ],
  });
  expect(session.getPendingPermissions()).toEqual([]);
  appServer.assertNoErrors();
});
