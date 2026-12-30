import { describe, expect, test } from "vitest";

import type {
  CodexThreadForkParams,
  CodexThreadForkResponse,
  CodexThreadRollbackParams,
  CodexThreadRollbackResponse,
} from "./app-server-transport.js";
import { revertCodexConversation } from "./rewind.js";
import type { CodexRewindClient, CodexUserMessageTurnIndex } from "./rewind.js";

function turnIndex(
  target: { index: number; turnId: string | null },
  count: number,
): CodexUserMessageTurnIndex {
  return {
    resolve: () => target,
    count: () => count,
    list: () =>
      Array.from({ length: count }, (_, index) => ({
        messageId: `user-${index}`,
        turnId: index <= target.index ? target.turnId : `turn-${index}`,
      })),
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

function rollbackResponse(id: string): CodexThreadRollbackResponse {
  return { thread: { id, turns: [] } };
}

describe("Codex conversation rewind", () => {
  test("forks before the target turn for paginated history and preserves session config", async () => {
    const requests: Array<{ method: string; params: unknown }> = [];
    const forks: CodexThreadForkParams[] = [];
    let selectedThread = "";
    const client: CodexRewindClient = {
      request: async (method, params) => {
        requests.push({ method, params });
        return { thread: { historyMode: "paginated" } };
      },
      forkThread: async (params) => {
        forks.push(params);
        return forkResponse("forked-thread");
      },
    };

    await revertCodexConversation({
      client,
      threadId: "thread-1",
      messageId: "user-2",
      cwd: "/workspace/project",
      model: "gpt-5.4",
      serviceTier: "fast",
      config: { model_provider: "openai" },
      userMessageTurns: turnIndex({ index: 1, turnId: "turn-2" }, 3),
      threadRollbackAvailable: true,
      setThreadId: (threadId) => {
        selectedThread = threadId;
      },
    });

    expect(requests).toEqual([
      { method: "thread/read", params: { threadId: "thread-1", includeTurns: false } },
    ]);
    expect(forks).toEqual([
      {
        threadId: "thread-1",
        cwd: "/workspace/project",
        model: "gpt-5.4",
        serviceTier: "fast",
        config: { model_provider: "openai" },
        excludeTurns: true,
        persistExtendedHistory: true,
        beforeTurnId: "turn-2",
      },
    ]);
    expect(selectedThread).toBe("forked-thread");
  });

  test("forks and rolls back legacy history by the number of user turns", async () => {
    const calls: Array<{
      kind: "fork" | "rollback";
      value: CodexThreadForkParams | CodexThreadRollbackParams;
    }> = [];
    const client: CodexRewindClient = {
      request: async () => ({ thread: { historyMode: "legacy" } }),
      forkThread: async (params) => {
        calls.push({ kind: "fork", value: params });
        return forkResponse("forked-thread");
      },
      rollbackThread: async (params) => {
        calls.push({ kind: "rollback", value: params });
        return rollbackResponse("rolled-back-thread");
      },
    };
    let selectedThread = "";

    await revertCodexConversation({
      client,
      threadId: "thread-1",
      messageId: "user-1",
      userMessageTurns: turnIndex({ index: 1, turnId: "turn-1" }, 4),
      threadRollbackAvailable: true,
      setThreadId: (threadId) => {
        selectedThread = threadId;
      },
    });

    expect(calls).toEqual([
      {
        kind: "fork",
        value: {
          threadId: "thread-1",
          cwd: null,
          model: null,
          serviceTier: null,
          excludeTurns: true,
          persistExtendedHistory: true,
        },
      },
      { kind: "rollback", value: { threadId: "forked-thread", numTurns: 3 } },
    ]);
    expect(selectedThread).toBe("rolled-back-thread");
  });

  test("rejects a rewind target that has no containing turn", async () => {
    const client: CodexRewindClient = {
      request: async () => ({ thread: { historyMode: "paginated" } }),
      forkThread: async () => forkResponse("unused"),
    };

    await expect(
      revertCodexConversation({
        client,
        threadId: "thread-1",
        messageId: "user-1",
        userMessageTurns: turnIndex({ index: 0, turnId: null }, 1),
        threadRollbackAvailable: false,
        setThreadId: () => undefined,
      }),
    ).rejects.toThrow("Codex could not find the turn containing user message user-1");
  });
});
