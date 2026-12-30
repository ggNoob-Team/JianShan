import { afterEach, expect, test } from "vitest";

import type { AgentSessionConfig, AgentStreamEvent } from "../agent-sdk-types.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { CodexAppServerAgentSession } from "./codex-app-server-agent.js";
import {
  createFakeCodexAppServer,
  waitForNextEvent,
  type FakeCodexAppServer,
} from "./codex/test-utils/fake-app-server.js";

const sessions: CodexAppServerAgentSession[] = [];

function createSession(
  spawn: () => Promise<FakeCodexAppServer>,
  persistence: { sessionId: string } | null = null,
): CodexAppServerAgentSession {
  const session = new CodexAppServerAgentSession(
    {
      provider: "codex",
      cwd: "/workspace/upstream-y70",
      modeId: "auto",
      model: "gpt-5.4",
    } satisfies AgentSessionConfig,
    persistence,
    createTestLogger(),
    async () => (await spawn()).child,
  );
  sessions.push(session);
  return session;
}

async function identify(appServer: FakeCodexAppServer, turnId: string): Promise<void> {
  await appServer.waitForTurnStart();
  const started = waitForNextEvent(sessions.at(-1)!, "turn_started");
  appServer.startsTurn({ threadId: "thread-1", turnId });
  await started;
}

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.close()));
});

test("Codex carries model, thinking, mode, and MCP settings into a later turn request", async () => {
  const appServer = createFakeCodexAppServer();
  const session = createSession(async () => appServer);
  await session.connect();
  await session.setModel("gpt-5.4");
  await session.setThinkingOption("xhigh");
  await session.setMode("full-access");

  const run = session.run("inspect with the selected runtime settings");
  await appServer.waitForTurnStart();
  const request = appServer.requests().findLast((message) => message.method === "turn/start");
  expect(request?.params).toMatchObject({
    model: "gpt-5.4",
    cwd: "/workspace/upstream-y70",
    approvalPolicy: "never",
  });
  appServer.startsTurn({ threadId: "thread-1", turnId: "settings-turn" });
  appServer.says({ threadId: "thread-1", itemId: "settings-answer", text: "Settings applied." });
  appServer.completeTurn();

  await expect(run).resolves.toMatchObject({
    sessionId: "thread-1",
    finalText: "Settings applied.",
  });
  expect(session.getPendingPermissions()).toEqual([]);
  appServer.assertNoErrors();
});

test("Codex associates notifications with the active turn and ignores late notifications from another thread", async () => {
  const appServer = createFakeCodexAppServer();
  const session = createSession(async () => appServer);
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));
  const run = session.run("correlate the stream");
  await identify(appServer, "active-turn");

  appServer.child.stdout.write(
    `${JSON.stringify({
      method: "item/agentMessage/delta",
      params: { threadId: "other-thread", itemId: "late", delta: "ignored" },
    })}\n`,
  );
  appServer.says({ threadId: "thread-1", itemId: "active", text: "Active response." });
  appServer.completeTurn();

  await expect(run).resolves.toMatchObject({ finalText: "Active response." });
  expect(events).not.toContainEqual(
    expect.objectContaining({ item: expect.objectContaining({ text: "ignored" }) }),
  );
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "turn_completed",
      turnId: expect.stringMatching(/^codex-turn-/),
    }),
  );
  appServer.assertNoErrors();
});

test("Codex rejects a failed turn, clears the active state, and accepts a recovery turn", async () => {
  const appServer = createFakeCodexAppServer();
  const session = createSession(async () => appServer);

  const failed = session.run("trigger a recoverable provider failure");
  await appServer.waitForTurnStart();
  appServer.startsTurn({ threadId: "thread-1", turnId: "failed-turn" });
  appServer.completeTurn({ status: "failed", error: { message: "fixture provider failure" } });
  await expect(failed).rejects.toThrow("fixture provider failure");
  expect(session.getPendingPermissions()).toEqual([]);

  const recovered = session.run("continue after failure");
  await appServer.waitForTurnStart();
  appServer.startsTurn({ threadId: "thread-1", turnId: "recovered-turn" });
  appServer.says({ threadId: "thread-1", itemId: "recovered", text: "Recovered." });
  appServer.completeTurn();
  await expect(recovered).resolves.toMatchObject({ finalText: "Recovered." });
  appServer.assertNoErrors();
});

test("Codex resumes a persisted thread, handles a streamed approval, and releases permission state", async () => {
  const appServer = createFakeCodexAppServer();
  const session = createSession(async () => appServer, { sessionId: "thread-1" });
  await session.connect();
  expect(appServer.requests().some((request) => request.method === "thread/resume")).toBe(true);
  expect(appServer.requests().some((request) => request.method === "thread/start")).toBe(false);

  const run = session.run("continue the resumed session");
  await appServer.waitForTurnStart();
  appServer.startsTurn({ threadId: "thread-1", turnId: "resume-turn" });
  const permission = await new Promise<AgentStreamEvent>((resolve) => {
    const unsubscribe = session.subscribe((event) => {
      if (event.type === "permission_requested") {
        unsubscribe();
        resolve(event);
      }
    });
    appServer.requestCommandApproval({
      itemId: "resume-command",
      threadId: "thread-1",
      turnId: "resume-turn",
      command: "echo resumed",
      cwd: "/workspace/upstream-y70",
      reason: "Verify resumed state",
    });
  });
  if (permission.type !== "permission_requested") throw new Error("Expected approval");
  await session.respondToPermission(permission.request.id, {
    behavior: "deny",
    message: "Keep state",
  });
  await expect(appServer.waitForCommandApprovalDecision("resume-command")).resolves.toEqual({
    decision: "decline",
  });
  appServer.completeTurn({ status: "interrupted" });
  await expect(run).resolves.toMatchObject({ sessionId: "thread-1", finalText: "" });
  expect(session.getPendingPermissions()).toEqual([]);
  await session.close();
  expect(session.getPendingPermissions()).toEqual([]);
  appServer.assertNoErrors();
});
