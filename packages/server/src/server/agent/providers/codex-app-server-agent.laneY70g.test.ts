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

function createConfig(): AgentSessionConfig {
  return {
    provider: "codex",
    cwd: "/workspace/lane-y70g",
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

function notification(method: string, params: Record<string, unknown>): string {
  return `${JSON.stringify({ method, params })}\n`;
}

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.close()));
});

test("Codex app-server protocol events map dynamic tools, legacy command telemetry, patches, and usage", async () => {
  const appServer = createFakeCodexAppServer({ "turn/interrupt": () => ({}) });
  const session = createSession(appServer);
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));

  const run = session.run("inspect the generated files");
  await appServer.waitForTurnStart();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const turnStarted = waitForNextEvent(session, "turn_started");
  appServer.startsTurn({ threadId: "thread-1", turnId: "turn-protocol" });
  await turnStarted;
  appServer.child.stdout.write(
    notification("thread/tokenUsage/updated", {
      threadId: "thread-1",
      tokenUsage: {
        model_context_window: 128000,
        last: { total_tokens: 900, inputTokens: 600, cachedInputTokens: 100, outputTokens: 200 },
      },
    }),
  );
  appServer.child.stdout.write(
    notification("item/reasoning/summaryTextDelta", {
      threadId: "thread-1",
      itemId: "reasoning-1",
      delta: "Checking generated files",
    }),
  );
  appServer.child.stdout.write(
    notification("codex/event/exec_command_begin", {
      threadId: "thread-1",
      msg: {
        type: "exec_command_begin",
        call_id: "command-1",
        command: ["/bin/zsh", "-lc", "printf generated"],
        cwd: "/workspace/lane-y70g",
      },
    }),
  );
  appServer.child.stdout.write(
    notification("codex/event/exec_command_output_delta", {
      threadId: "thread-1",
      msg: {
        type: "exec_command_output_delta",
        call_id: "command-1",
        chunk: "Z2VuZXJhdGVk",
      },
    }),
  );
  appServer.child.stdout.write(
    notification("codex/event/exec_command_end", {
      threadId: "thread-1",
      msg: {
        type: "exec_command_end",
        call_id: "command-1",
        command: ["/bin/zsh", "-lc", "printf generated"],
        cwd: "/workspace/lane-y70g",
        exit_code: 0,
        success: true,
      },
    }),
  );
  appServer.child.stdout.write(
    notification("codex/event/terminal_interaction", {
      threadId: "thread-1",
      msg: {
        type: "terminal_interaction",
        process_id: 42,
        stdin: "y\n",
      },
    }),
  );
  appServer.child.stdout.write(
    notification("codex/event/patch_apply_begin", {
      threadId: "thread-1",
      msg: {
        type: "patch_apply_begin",
        call_id: "patch-1",
        changes: [
          { path: "/workspace/lane-y70g/out.txt", kind: "modify", content: "@@\n-old\n+new" },
        ],
      },
    }),
  );
  appServer.child.stdout.write(
    notification("codex/event/patch_apply_end", {
      threadId: "thread-1",
      msg: {
        type: "patch_apply_end",
        call_id: "patch-1",
        changes: [
          { path: "/workspace/lane-y70g/out.txt", kind: "modify", content: "@@\n-old\n+new" },
        ],
        stdout: "Applied 1 patch",
        success: true,
      },
    }),
  );
  appServer.child.stdout.write(
    notification("item/completed", {
      threadId: "thread-1",
      item: {
        id: "dynamic-tool-1",
        type: "mcpToolCall",
        status: "completed",
        server: "fixture",
        tool: "deploy_preview",
        arguments: { environment: "staging" },
        result: { accepted: true, deploymentId: "preview-1" },
      },
    }),
  );
  appServer.says({
    threadId: "thread-1",
    itemId: "assistant-1",
    text: "Generated files are ready.",
  });
  appServer.completeTurn();

  const result = await run;
  expect(result.finalText).toBe("Generated files are ready.");
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "usage_updated",
      provider: "codex",
      turnId: expect.stringMatching(/^codex-turn-/),
      usage: {
        inputTokens: 600,
        cachedInputTokens: 100,
        outputTokens: 200,
        contextWindowMaxTokens: 128000,
        contextWindowUsedTokens: 900,
      },
    }),
  );
  expect(events).toContainEqual({
    type: "timeline",
    provider: "codex",
    turnId: expect.stringMatching(/^codex-turn-/),
    item: {
      type: "reasoning",
      text: "Checking generated files",
    },
  });
  expect(events).toContainEqual({
    type: "timeline",
    provider: "codex",
    turnId: expect.stringMatching(/^codex-turn-/),
    item: expect.objectContaining({
      type: "tool_call",
      callId: "command-1",
      name: "shell",
      status: "completed",
      detail: {
        type: "shell",
        command: "printf generated",
        cwd: "/workspace/lane-y70g",
        output: "generated",
        exitCode: 0,
      },
    }),
  });
  expect(events).toContainEqual({
    type: "timeline",
    provider: "codex",
    turnId: expect.stringMatching(/^codex-turn-/),
    item: {
      type: "tool_call",
      callId: "terminal-session-42-1",
      name: "terminal",
      status: "completed",
      error: null,
      detail: { type: "plain_text", text: "y\n", icon: "square_terminal" },
      metadata: { processId: "42" },
    },
  });
  expect(events).toContainEqual({
    type: "timeline",
    provider: "codex",
    turnId: expect.stringMatching(/^codex-turn-/),
    item: expect.objectContaining({
      type: "tool_call",
      callId: "patch-1",
      name: "apply_patch",
      status: "completed",
      detail: expect.objectContaining({
        type: "edit",
        filePath: "out.txt",
        unifiedDiff: "@@\n-old\n+new",
      }),
    }),
  });
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "timeline",
      provider: "codex",
      turnId: expect.stringMatching(/^codex-turn-/),
      item: expect.objectContaining({
        type: "tool_call",
        callId: "dynamic-tool-1",
        name: "fixture.deploy_preview",
        status: "completed",
        error: null,
        detail: {
          type: "unknown",
          input: { environment: "staging" },
          output: { accepted: true, deploymentId: "preview-1" },
        },
      }),
    }),
  );
  expect(result.timeline).toContainEqual({
    type: "assistant_message",
    text: "Generated files are ready.",
    messageId: "assistant-1",
  });
  appServer.assertNoErrors();
});

test("Codex waits for native turn identification when interrupted during start and recovers on the next turn", async () => {
  const appServer = createFakeCodexAppServer({ "turn/interrupt": () => ({}) });
  const session = createSession(appServer);

  const first = session.run("stop before the native turn starts");
  await appServer.waitForTurnStart();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const interrupt = session.interrupt();
  appServer.startsTurn({ threadId: "thread-1", turnId: "turn-before-interrupt" });
  const interruptRequest = await appServer.waitForRequest("turn/interrupt");
  expect(interruptRequest).toEqual({
    threadId: "thread-1",
    turnId: "",
  });
  appServer.completeTurn({ status: "interrupted" });
  await expect(interrupt).resolves.toBeUndefined();
  await expect(first).resolves.toMatchObject({ finalText: "", timeline: [] });

  const second = session.run("recover after interruption");
  await appServer.waitForTurnStart();
  await new Promise<void>((resolve) => setImmediate(resolve));
  appServer.startsTurn({ threadId: "thread-1", turnId: "turn-recovered" });
  appServer.says({ threadId: "thread-1", itemId: "recovered-message", text: "Recovered." });
  appServer.completeTurn();

  await expect(second).resolves.toMatchObject({
    sessionId: "thread-1",
    finalText: "Recovered.",
    timeline: [{ type: "assistant_message", text: "Recovered.", messageId: "recovered-message" }],
  });
  appServer.assertNoErrors();
});
