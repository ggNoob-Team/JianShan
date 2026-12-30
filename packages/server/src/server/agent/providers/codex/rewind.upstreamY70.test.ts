import { expect, test } from "vitest";

import type { CodexThreadForkParams, CodexThreadForkResponse } from "./app-server-transport.js";
import { revertCodexConversation } from "./rewind.js";
import type {
  CodexRewindClient,
  CodexUserMessageTurn,
  CodexUserMessageTurnIndex,
} from "./rewind.js";

function index(messages: CodexUserMessageTurn[]): CodexUserMessageTurnIndex {
  return {
    resolve: (messageId) => {
      const found = messages.findIndex((message) => message.messageId === messageId);
      return found < 0 ? null : { index: found, turnId: messages[found]!.turnId };
    },
    count: () => messages.length,
    list: () => messages,
  };
}

function forkResponse(id: string): CodexThreadForkResponse {
  return {
    thread: { id, turns: [] },
    model: "gpt-5.4",
    modelProvider: "openai",
    serviceTier: null,
    cwd: "/workspace/project",
    runtimeWorkspaceRoots: [],
    instructionSources: [],
    approvalPolicy: "on-request",
    approvalsReviewer: null,
    sandbox: { type: "workspaceWrite", networkAccess: false },
    activePermissionProfile: null,
    reasoningEffort: null,
  };
}

test("upstream Codex rewind cuts an entire steered native turn and carries fork settings", async () => {
  const messages: CodexUserMessageTurn[] = [
    { messageId: "user-1", turnId: "turn-1" },
    { messageId: "steered-1", turnId: "turn-1" },
    { messageId: "user-2", turnId: "turn-2" },
  ];
  const forks: CodexThreadForkParams[] = [];
  const client: CodexRewindClient = {
    request: async () => ({ thread: { historyMode: "paginated" } }),
    forkThread: async (params) => {
      forks.push(params);
      return forkResponse("forked-upstream");
    },
  };
  let selectedThread = "";

  const cut = await revertCodexConversation({
    client,
    threadId: "thread-original",
    messageId: "steered-1",
    cwd: "/workspace/project",
    model: "gpt-5.4",
    serviceTier: "fast",
    config: { model_provider: "openai" },
    developerInstructions: "Keep the repository unchanged.",
    userMessageTurns: index(messages),
    threadRollbackAvailable: true,
    setThreadId: (threadId) => {
      selectedThread = threadId;
    },
  });

  expect(cut).toEqual({ kind: "after", retainedMessageId: null });
  expect(selectedThread).toBe("forked-upstream");
  expect(forks).toEqual([
    {
      threadId: "thread-original",
      cwd: "/workspace/project",
      model: "gpt-5.4",
      serviceTier: "fast",
      config: { model_provider: "openai" },
      developerInstructions: "Keep the repository unchanged.",
      excludeTurns: true,
      persistExtendedHistory: true,
      beforeTurnId: "turn-1",
    },
  ]);
});
