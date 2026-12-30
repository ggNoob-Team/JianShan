import { afterEach, expect, test } from "vitest";

import type { AgentSessionConfig } from "../agent-sdk-types.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import {
  CodexAppServerAgentSession,
  mapCodexPatchNotificationToToolCall,
} from "./codex-app-server-agent.js";
import {
  createFakeCodexAppServer,
  waitForNextEvent,
  waitForNextPermission,
  type FakeCodexAppServer,
} from "./codex/test-utils/fake-app-server.js";

const sessions: CodexAppServerAgentSession[] = [];

function createConfig(): AgentSessionConfig {
  return {
    provider: "codex",
    cwd: "/workspace/lane-a70f",
    modeId: "auto",
    model: "gpt-5.4",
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

test("Codex carries user input, tool approval, cancellation, and recovery across three queued turns", async () => {
  let turnStartCount = 0;
  const turnStartWaiters = new Map<number, () => void>();
  const interruptRequests: unknown[] = [];
  const waitForTurnStartRequest = (number: number): Promise<void> => {
    if (turnStartCount >= number) return Promise.resolve();
    return new Promise((resolve) => turnStartWaiters.set(number, resolve));
  };
  const appServer = createFakeCodexAppServer({
    "turn/start": () => {
      turnStartCount += 1;
      turnStartWaiters.get(turnStartCount)?.();
      return {};
    },
    "turn/interrupt": (params) => {
      interruptRequests.push(params);
      return {};
    },
  });
  const session = createSession(appServer);

  const first = session.run("choose the deployment target");
  await waitForTurnStartRequest(1);
  const firstTurnStarted = waitForNextEvent(session, "turn_started");
  appServer.startsTurn({ threadId: "thread-1", turnId: "lane-turn-1" });
  await firstTurnStarted;

  const question = waitForNextPermission(session);
  appServer.requestUserInput({
    itemId: "deployment-question",
    threadId: "thread-1",
    turnId: "lane-turn-1",
    questions: [
      {
        id: "target",
        header: "Target",
        question: "Where should this deploy?",
        options: [{ label: "staging" }, { label: "production" }],
      },
    ],
  });
  const requestedQuestion = await question;
  expect(requestedQuestion.request).toMatchObject({
    id: "permission-deployment-question",
    name: "request_user_input",
    kind: "question",
    metadata: { itemId: "deployment-question", turnId: "lane-turn-1" },
  });
  await session.respondToPermission(requestedQuestion.request.id, {
    behavior: "allow",
    updatedInput: { answers: { Target: "staging" } },
  });
  await expect(appServer.waitForApprovalDecision("deployment-question")).resolves.toEqual({
    answers: { target: { answers: ["staging"] } },
  });
  appServer.says({
    threadId: "thread-1",
    itemId: "first-answer",
    text: "Deploying to staging.",
  });
  appServer.completeTurn();
  await expect(first).resolves.toMatchObject({
    finalText: "Deploying to staging.",
    timeline: [
      {
        type: "tool_call",
        callId: "deployment-question",
        name: "request_user_input",
        status: "running",
      },
      {
        type: "tool_call",
        callId: "deployment-question",
        name: "request_user_input",
        status: "completed",
      },
      { type: "assistant_message", text: "Deploying to staging.", messageId: "first-answer" },
    ],
  });

  const second = session.run("run the deployment command");
  await waitForTurnStartRequest(2);
  const secondTurnStarted = waitForNextEvent(session, "turn_started");
  appServer.startsTurn({ threadId: "thread-1", turnId: "lane-turn-2" });
  await secondTurnStarted;
  const approval = waitForNextPermission(session);
  appServer.requestCommandApproval({
    itemId: "deployment-command",
    threadId: "thread-1",
    turnId: "lane-turn-2",
    command: "deploy --target staging",
    cwd: "/workspace/lane-a70f",
    reason: "The deployment command changes the remote environment",
  });
  const requestedApproval = await approval;
  expect(requestedApproval.request).toMatchObject({
    name: "CodexBash",
    input: { command: "deploy --target staging", cwd: "/workspace/lane-a70f" },
  });

  await session.respondToPermission(requestedApproval.request.id, {
    behavior: "deny",
    message: "Cancel the deployment before stopping the turn",
  });
  await expect(appServer.waitForCommandApprovalDecision("deployment-command")).resolves.toEqual({
    decision: "decline",
  });
  const interrupt = session.interrupt();
  appServer.completeTurn({ status: "interrupted" });
  await expect(interrupt).resolves.toBeUndefined();
  expect(interruptRequests).toEqual([{ threadId: "thread-1", turnId: "lane-turn-2" }]);
  await expect(second).resolves.toMatchObject({
    finalText: "",
    timeline: [
      {
        type: "tool_call",
        callId: "deployment-command",
        name: "shell",
        status: "failed",
      },
    ],
  });
  expect(session.getPendingPermissions()).toEqual([]);

  const third = session.run("verify the deployment");
  await waitForTurnStartRequest(3);
  const thirdTurnStarted = waitForNextEvent(session, "turn_started");
  appServer.startsTurn({ threadId: "thread-1", turnId: "lane-turn-3" });
  await thirdTurnStarted;
  appServer.says({
    threadId: "thread-1",
    itemId: "third-answer",
    text: "Deployment verified.",
  });
  appServer.completeTurn();
  await expect(third).resolves.toMatchObject({
    finalText: "Deployment verified.",
    timeline: [
      { type: "assistant_message", text: "Deployment verified.", messageId: "third-answer" },
    ],
  });
  appServer.assertNoErrors();
});

test("Codex maps completed patch output files and apply status through the public mapper", () => {
  expect(
    mapCodexPatchNotificationToToolCall({
      callId: "patch-completed-output",
      changes: [
        {
          path: "/workspace/lane-a70f/src/config.ts",
          kind: "modify",
          content: "@@\n-old\n+new\n",
        },
      ],
      cwd: "/workspace/lane-a70f",
      stdout: "Applied 1 patch",
      stderr: "",
      success: true,
      running: false,
    }),
  ).toMatchObject({
    type: "tool_call",
    callId: "patch-completed-output",
    name: "apply_patch",
    status: "completed",
    error: null,
    detail: {
      type: "edit",
      filePath: "src/config.ts",
      unifiedDiff: "@@\n-old\n+new",
    },
  });
});
