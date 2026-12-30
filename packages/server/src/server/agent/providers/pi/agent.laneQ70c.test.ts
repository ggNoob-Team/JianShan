import { describe, expect, test } from "vitest";

import type { AgentSession, AgentSessionConfig, AgentStreamEvent } from "../../agent-sdk-types.js";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { PiRpcAgentClient } from "./agent.js";
import { FakePi } from "./test-utils/fake-pi.js";

class SessionEvents {
  readonly events: AgentStreamEvent[] = [];
  private readonly waiters: Array<{
    predicate: (event: AgentStreamEvent) => boolean;
    resolve: (event: AgentStreamEvent) => void;
  }> = [];

  constructor(session: AgentSession) {
    session.subscribe((event) => {
      this.events.push(event);
      for (let index = 0; index < this.waiters.length; index += 1) {
        const waiter = this.waiters[index];
        if (!waiter.predicate(event)) continue;
        this.waiters.splice(index, 1);
        index -= 1;
        waiter.resolve(event);
      }
    });
  }

  timelineItems(): Extract<AgentStreamEvent, { type: "timeline" }>["item"][] {
    return this.events
      .filter(
        (event): event is Extract<AgentStreamEvent, { type: "timeline" }> =>
          event.type === "timeline",
      )
      .map((event) => event.item);
  }

  nextTurnCompletion(): Promise<Extract<AgentStreamEvent, { type: "turn_completed" }>> {
    return this.next(
      (event): event is Extract<AgentStreamEvent, { type: "turn_completed" }> =>
        event.type === "turn_completed",
    );
  }

  nextTurnFailure(): Promise<Extract<AgentStreamEvent, { type: "turn_failed" }>> {
    return this.next(
      (event): event is Extract<AgentStreamEvent, { type: "turn_failed" }> =>
        event.type === "turn_failed",
    );
  }

  nextTurnCancellation(): Promise<Extract<AgentStreamEvent, { type: "turn_canceled" }>> {
    return this.next(
      (event): event is Extract<AgentStreamEvent, { type: "turn_canceled" }> =>
        event.type === "turn_canceled",
    );
  }

  nextPermissionRequest(): Promise<Extract<AgentStreamEvent, { type: "permission_requested" }>> {
    return this.next(
      (event): event is Extract<AgentStreamEvent, { type: "permission_requested" }> =>
        event.type === "permission_requested",
    );
  }

  private next<T extends AgentStreamEvent>(
    predicate: (event: AgentStreamEvent) => event is T,
  ): Promise<T> {
    const existing = this.events.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve) => {
      this.waiters.push({
        predicate,
        resolve: (event) => {
          if (predicate(event)) resolve(event);
        },
      });
    });
  }
}

function createConfig(): AgentSessionConfig {
  return {
    provider: "pi",
    cwd: "/tmp/paseo-pi-laneq",
    model: "openai/gpt-5.6",
    modeId: "default",
  };
}

async function createSession(pi = new FakePi()): Promise<{
  pi: FakePi;
  session: AgentSession;
  events: SessionEvents;
}> {
  const client = new PiRpcAgentClient({ logger: createTestLogger(), runtime: pi });
  const session = await client.createSession(createConfig());
  return { pi, session, events: new SessionEvents(session) };
}

describe("Pi RPC session offline SDK boundary", () => {
  test("forwards structured messages and projects assistant plus tool events", async () => {
    const pi = new FakePi();
    pi.queueSessionSetup((runtime) => {
      runtime.state = {
        ...runtime.state,
        model: {
          provider: "openai",
          id: "gpt-4o",
          input: ["text", "image"],
        },
      };
    });
    const { session, events } = await createSession(pi);
    const runtime = pi.latestSession();

    try {
      const { turnId } = await session.startTurn(
        [
          { type: "text", text: "inspect the fixture" },
          { type: "image", data: "aGVsbG8=", mimeType: "image/png" },
        ],
        { clientMessageId: "client-message-1" },
      );

      expect(runtime.prompts).toEqual([{ message: "inspect the fixture", imageCount: 1 }]);
      runtime.emit({ type: "turn_start" });
      runtime.finishSubmittedUserMessage({
        id: "pi-user-1",
        parentId: null,
        text: "inspect the fixture",
      });
      runtime.emit({
        type: "message_start",
        message: { role: "assistant", content: [], responseId: "response-1" },
      });
      runtime.emit({
        type: "message_update",
        message: { role: "assistant", content: [], responseId: "response-1" },
        assistantMessageEvent: { type: "text_delta", delta: "done" },
      });
      runtime.emit({
        type: "tool_execution_start",
        toolCallId: "tool-1",
        toolName: "bash",
        args: { command: "echo hi" },
      });
      runtime.emit({
        type: "tool_execution_end",
        toolCallId: "tool-1",
        toolName: "bash",
        result: { output: "hi\n", exitCode: 0 },
        isError: false,
      });
      runtime.finishTurn();
      await expect(events.nextTurnCompletion()).resolves.toMatchObject({
        type: "turn_completed",
        provider: "pi",
        turnId,
      });

      expect(events.timelineItems()).toEqual([
        {
          type: "user_message",
          text: "inspect the fixture",
          messageId: "pi-user-1",
          clientMessageId: "client-message-1",
        },
        {
          type: "assistant_message",
          text: "done",
          messageId: "response-1",
        },
        {
          type: "tool_call",
          callId: "tool-1",
          name: "bash",
          status: "running",
          detail: { type: "shell", command: "echo hi" },
          error: null,
        },
        {
          type: "tool_call",
          callId: "tool-1",
          name: "bash",
          status: "completed",
          detail: { type: "shell", command: "echo hi", output: "hi\n", exitCode: 0 },
          error: null,
        },
      ]);
    } finally {
      await session.close();
    }
  });

  test("bridges a permission request and records its resolution before the turn completes", async () => {
    const { pi, session, events } = await createSession();
    const runtime = pi.latestSession();

    try {
      const { turnId } = await session.startTurn("approve the command");
      runtime.emit({ type: "turn_start" });
      runtime.emit({
        type: "extension_ui_request",
        id: "permission-1",
        method: "confirm",
        title: "Run command?",
        message: "Allow the fixture command",
      });

      const permission = await events.nextPermissionRequest();
      expect(permission).toMatchObject({
        type: "permission_requested",
        provider: "pi",
        turnId,
        request: {
          id: "permission-1",
          kind: "question",
          title: "Run command?\n\nAllow the fixture command",
          provider: "pi",
        },
      });
      expect(session.getPendingPermissions()).toHaveLength(1);

      await session.respondToPermission("permission-1", {
        behavior: "allow",
        updatedInput: { answers: { Response: "Yes" } },
      });
      expect(runtime.extensionUiResponses).toEqual([
        { id: "permission-1", response: { confirmed: true } },
      ]);
      expect(session.getPendingPermissions()).toEqual([]);
      expect(events.events).toContainEqual(
        expect.objectContaining({
          type: "permission_resolved",
          provider: "pi",
          requestId: "permission-1",
          turnId,
        }),
      );

      runtime.finishTurn();
      await events.nextTurnCompletion();
    } finally {
      await session.close();
    }
  });

  test("surfaces provider terminal errors and can recover on the next turn", async () => {
    const { pi, session, events } = await createSession();
    const runtime = pi.latestSession();

    try {
      const first = await session.startTurn("first request");
      runtime.emit({ type: "turn_start" });
      runtime.finishTurn({
        role: "assistant",
        provider: "openai",
        model: "gpt-5.6",
        responseId: "response-error",
        stopReason: "error",
        errorMessage: "upstream overloaded",
        content: [{ type: "thinking", thinking: "partial reasoning" }],
      });

      await expect(events.nextTurnFailure()).resolves.toEqual({
        type: "turn_failed",
        provider: "pi",
        turnId: first.turnId,
        error:
          'upstream overloaded (stopReason=error, model=openai/gpt-5.6, responseId=response-error, partial="partial reasoning")',
      });

      const second = await session.startTurn("retry request");
      runtime.emit({ type: "turn_start" });
      runtime.emit({
        type: "message_update",
        message: { role: "assistant", content: [], responseId: "response-ok" },
        assistantMessageEvent: { type: "text_delta", delta: "recovered" },
      });
      runtime.finishTurn();

      await expect(events.nextTurnCompletion()).resolves.toMatchObject({
        type: "turn_completed",
        provider: "pi",
        turnId: second.turnId,
      });
      expect(events.timelineItems()).toContainEqual({
        type: "assistant_message",
        text: "recovered",
        messageId: "response-ok",
      });
    } finally {
      await session.close();
    }
  });

  test("cancels an active turn through the injected runtime and permits a clean retry", async () => {
    const { pi, session, events } = await createSession();
    const runtime = pi.latestSession();

    try {
      const first = await session.startTurn("cancel this request");
      await session.interrupt();
      await expect(events.nextTurnCancellation()).resolves.toEqual({
        type: "turn_canceled",
        provider: "pi",
        reason: "interrupted",
        turnId: first.turnId,
      });
      expect(runtime.controlRequests).toEqual(["clear_queue", "abort"]);
      expect(session.getPendingPermissions()).toEqual([]);

      const second = await session.startTurn("retry after cancel");
      runtime.emit({ type: "turn_start" });
      runtime.finishTurn();
      await expect(events.nextTurnCompletion()).resolves.toMatchObject({
        type: "turn_completed",
        provider: "pi",
        turnId: second.turnId,
      });
    } finally {
      await session.close();
    }
  });

  test("closes the runtime once, releases usage state, and keeps cleanup idempotent", async () => {
    const { pi, session } = await createSession();
    const runtime = pi.latestSession();
    const usageBeforeClose = session.usageSession?.();

    expect(usageBeforeClose).toMatchObject({
      provider: "pi",
      sessionKey: expect.any(String),
      env: {},
    });

    await session.close();
    await session.close();

    expect(session.usageSession?.()).toBeNull();
    expect(runtime.abortRequested).toBe(false);
  });
});
