import { afterEach, describe, expect, test } from "vitest";

import type { AgentSessionConfig, AgentStreamEvent } from "../agent-sdk-types.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { CodexAppServerAgentSession } from "./codex-app-server-agent.js";
import {
  createFakeCodexAppServer,
  waitForNextEvent,
  waitForNextPermission,
  type FakeCodexAppServer,
} from "./codex/test-utils/fake-app-server.js";

const sessions: CodexAppServerAgentSession[] = [];

function createConfig(overrides: Partial<AgentSessionConfig> = {}): AgentSessionConfig {
  return {
    provider: "codex",
    cwd: "/workspace/project",
    modeId: "auto",
    model: "gpt-5.4",
    ...overrides,
  };
}

function createSession(
  appServer: FakeCodexAppServer,
  overrides: Partial<AgentSessionConfig> = {},
): CodexAppServerAgentSession {
  const session = new CodexAppServerAgentSession(
    createConfig(overrides),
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

describe("Codex app-server provider transitions", () => {
  test("cleans up a rejected turn/start so the next foreground turn can run", async () => {
    let attempts = 0;
    const appServer = createFakeCodexAppServer({
      "turn/start": () => {
        attempts += 1;
        return attempts === 1
          ? { __jsonRpcError: { code: -32603, message: "first turn rejected" } }
          : {};
      },
    });
    const session = createSession(appServer);

    await expect(session.startTurn("first")).rejects.toThrow("first turn rejected");

    const second = session.startTurn("second");
    await appServer.waitForTurnStart();
    appServer.startsTurn({ threadId: "thread-1", turnId: "native-second" });
    await expect(second).resolves.toMatchObject({ turnId: expect.any(String) });
    appServer.completeTurn();

    expect(attempts).toBe(2);
    appServer.assertNoErrors();
  });

  test("replays events that arrive before turn/start resolves into the run result", async () => {
    let appServer: FakeCodexAppServer;
    appServer = createFakeCodexAppServer({
      "turn/start": () => {
        appServer.says({
          threadId: "thread-1",
          itemId: "buffered-message",
          text: "Hello",
          chunks: ["Hel", "lo"],
        });
        appServer.completeTurn();
        return {};
      },
    });
    const session = createSession(appServer);

    const result = await session.run("buffer this turn");

    expect(result).toMatchObject({
      sessionId: "",
      finalText: "Hello",
      timeline: [
        { type: "assistant_message", text: "Hel", messageId: "buffered-message" },
        { type: "assistant_message", text: "lo", messageId: "buffered-message" },
      ],
    });
    appServer.assertNoErrors();
  });

  test("resolves a run as canceled without returning a partial completion", async () => {
    const appServer = createFakeCodexAppServer();
    const session = createSession(appServer);
    const started = waitForNextEvent(session, "turn_started");
    const running = session.run("cancel this turn");

    await appServer.waitForTurnStart();
    appServer.startsTurn({ threadId: "thread-1", turnId: "native-cancel" });
    await started;
    appServer.completeTurn({ status: "interrupted" });

    await expect(running).resolves.toMatchObject({
      sessionId: "thread-1",
      finalText: "",
      timeline: [],
    });
    appServer.assertNoErrors();
  });

  test("rejects a failed run and remains usable for a subsequent successful run", async () => {
    const appServer = createFakeCodexAppServer();
    const session = createSession(appServer);

    const failed = session.run("fail this turn");
    await appServer.waitForTurnStart();
    appServer.startsTurn({ threadId: "thread-1", turnId: "native-failed" });
    appServer.completeTurn({ status: "failed", error: { message: "Codex stopped" } });
    await expect(failed).rejects.toThrow("Codex stopped");

    const recovered = session.run("recover now");
    await appServer.waitForTurnStart();
    appServer.startsTurn({ threadId: "thread-1", turnId: "native-recovered" });
    appServer.completeTurn();
    await expect(recovered).resolves.toMatchObject({ sessionId: "thread-1" });
    appServer.assertNoErrors();
  });

  test("cancels an outstanding command approval when the session closes", async () => {
    const appServer = createFakeCodexAppServer();
    const session = createSession(appServer);
    await session.connect();

    const permission = waitForNextPermission(session);
    appServer.requestCommandApproval({
      itemId: "approval-item",
      threadId: "thread-1",
      turnId: "turn-1",
      command: "git status",
      cwd: "/workspace/project",
      reason: "Inspect the repository",
    });
    const requested = await permission;
    expect(requested.request.id).toBe("permission-approval-item");
    expect(requested.request.metadata).toMatchObject({
      itemId: "approval-item",
      threadId: "thread-1",
      turnId: "turn-1",
    });
    expect(session.getPendingPermissions()).toHaveLength(1);

    await session.close();

    expect(session.getPendingPermissions()).toEqual([]);
    await expect(
      session.respondToPermission(requested.request.id, { behavior: "allow" }),
    ).rejects.toThrow("No pending Codex app-server permission request");
    appServer.assertNoErrors();
  });

  test("rejects an active run when the app-server disconnects", async () => {
    const appServer = createFakeCodexAppServer();
    const session = createSession(appServer);
    const running = session.run("wait for transport");

    await appServer.waitForTurnStart();
    appServer.startsTurn({ threadId: "thread-1", turnId: "native-disconnect" });
    appServer.disconnect();

    await expect(running).rejects.toThrow("Codex app-server exited");
    expect(session.getPendingPermissions()).toEqual([]);
  });

  test("rejects a competing foreground start while the first start is still being admitted", async () => {
    const appServer = createFakeCodexAppServer();
    const session = createSession(appServer);
    const first = session.startTurn("first foreground turn");

    await expect(session.startTurn("second foreground turn")).rejects.toThrow(
      "A foreground turn is already active",
    );
    await appServer.waitForTurnStart();
    appServer.startsTurn({ threadId: "thread-1", turnId: "native-first" });
    await first;
    appServer.completeTurn();
    appServer.assertNoErrors();
  });

  test("maps persisted assistant and compaction items through public streamHistory", async () => {
    const appServer = createFakeCodexAppServer({
      "thread/read": () => ({
        thread: {
          turns: [
            {
              id: "history-turn",
              items: [
                {
                  type: "agentMessage",
                  id: "history-message",
                  text: "Recovered answer",
                  timestamp: "2026-12-01T00:00:00.000Z",
                },
                {
                  type: "contextCompaction",
                  id: "history-compaction",
                  createdAt: "2026-12-01T00:00:01.000Z",
                },
              ],
            },
          ],
        },
      }),
    });
    const session = new CodexAppServerAgentSession(
      createConfig(),
      { sessionId: "history-thread" },
      createTestLogger(),
      async () => appServer.child,
      {},
      false,
      false,
      false,
      undefined,
      "history",
    );
    sessions.push(session);

    await session.connect();
    const history: AgentStreamEvent[] = [];
    for await (const event of session.streamHistory()) history.push(event);

    expect(history).toEqual([
      {
        type: "timeline",
        provider: "codex",
        timestamp: "2026-12-01T00:00:00.000Z",
        item: {
          type: "assistant_message",
          text: "Recovered answer",
          messageId: "history-message",
        },
      },
      {
        type: "timeline",
        provider: "codex",
        timestamp: "2026-12-01T00:00:01.000Z",
        item: { type: "compaction", status: "completed" },
      },
    ]);
    appServer.assertNoErrors();
  });

  test("does not spawn or admit a turn after close", async () => {
    const appServer = createFakeCodexAppServer();
    const session = createSession(appServer);
    await session.close();

    await expect(session.startTurn("too late")).rejects.toThrow(
      "Codex app-server session is closed",
    );
    expect(appServer.requests()).toEqual([]);
  });
});
