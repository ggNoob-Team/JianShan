import { describe, expect, it } from "vitest";

import { createTestLogger } from "../../../test-utils/test-logger.js";
import type { AgentStreamEvent } from "../agent-sdk-types.js";
import { OpenCodeAgentClient } from "./opencode-agent.js";
import {
  TestOpenCodeClient,
  TestOpenCodeHarness,
} from "./opencode/test-utils/test-opencode-harness.js";
import { collectSessionTurnEvents } from "./test-utils/session-stream-adapter.js";

function createClient(runtime: TestOpenCodeHarness): OpenCodeAgentClient {
  return new OpenCodeAgentClient(createTestLogger(), undefined, {
    serverManager: runtime,
    createClient: runtime.createClient,
  });
}

describe("OpenCode agent offline event and lifecycle behavior", () => {
  it("translates a permission request, sends an explicit decision, and resolves it", async () => {
    const runtime = new TestOpenCodeHarness();
    const openCode = new TestOpenCodeClient();
    openCode.sessionPromptAsyncEvents = [];
    runtime.enqueueClient(openCode);
    const session = await createClient(runtime).createSession({
      provider: "opencode",
      cwd: "/tmp/opencode-lane",
    });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    try {
      const turn = await session.startTurn("inspect external files");
      openCode.emitEvent({
        type: "permission.asked",
        properties: {
          id: "permission-1",
          sessionID: "session-1",
          permission: "external_directory",
          patterns: ["/tmp/outside/*"],
          metadata: { reason: "Inspect outside files" },
        },
      });
      await expect
        .poll(() => session.getPendingPermissions(), { timeout: 10_000 })
        .toEqual([
          expect.objectContaining({
            id: "permission-1",
            provider: "opencode",
            kind: "tool",
            name: "external_directory",
            description: "Inspect outside files - Scope: /tmp/outside/*",
          }),
        ]);
      await session.respondToPermission("permission-1", {
        behavior: "allow",
        selectedActionId: "always",
      });
      expect(openCode.calls.permissionReply).toEqual([
        {
          requestID: "permission-1",
          directory: "/tmp/opencode-lane",
          reply: "once",
          message: undefined,
        },
      ]);
      openCode.emitEvent({
        type: "permission.replied",
        properties: { sessionID: "session-1", requestID: "permission-1", reply: "always" },
      });
      await expect.poll(() => session.getPendingPermissions(), { timeout: 10_000 }).toEqual([]);
      expect(turn.turnId).toMatch(/^opencode-turn-[0-9a-f-]+-0$/);
    } finally {
      await session.close();
    }
  });

  it("emits a failed turn for a synchronous prompt transport error and releases the session", async () => {
    const runtime = new TestOpenCodeHarness();
    const openCode = new TestOpenCodeClient();
    openCode.sessionPromptAsyncImplementation = async () => {
      throw new Error("offline prompt transport failed");
    };
    runtime.enqueueClient(openCode);
    const session = await createClient(runtime).createSession({
      provider: "opencode",
      cwd: "/tmp/opencode-lane",
    });
    try {
      const events = await collectSessionTurnEvents(session, "fail now");
      expect(events).toEqual([
        expect.objectContaining({
          type: "turn_started",
          provider: "opencode",
          turnId: expect.stringMatching(/^opencode-turn-[0-9a-f-]+-0$/),
        }),
        expect.objectContaining({
          type: "turn_failed",
          provider: "opencode",
          turnId: expect.stringMatching(/^opencode-turn-[0-9a-f-]+-0$/),
          error: "offline prompt transport failed",
        }),
      ]);
      expect(openCode.calls.sessionPromptAsync).toHaveLength(1);
    } finally {
      await session.close();
    }
    expect(runtime.acquisitions.every((acquisition) => acquisition.releaseCount === 1)).toBe(true);
  });

  it("aborts an active turn before accepting replacement work and preserves terminal ordering", async () => {
    const runtime = new TestOpenCodeHarness();
    const openCode = new TestOpenCodeClient();
    openCode.sessionPromptAsyncEvents = [];
    runtime.enqueueClient(openCode);
    const session = await createClient(runtime).createSession({
      provider: "opencode",
      cwd: "/tmp/opencode-lane",
    });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    try {
      await session.startTurn("first work");
      await session.interrupt();
      expect(openCode.calls.sessionAbort).toEqual([
        { sessionID: "session-1", directory: "/tmp/opencode-lane" },
      ]);
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "turn_canceled",
          provider: "opencode",
          turnId: expect.stringMatching(/^opencode-turn-[0-9a-f-]+-0$/),
          reason: "interrupted",
        }),
      );

      openCode.sessionPromptAsyncEvents = [
        {
          type: "message.updated",
          properties: {
            info: { id: "assistant-1", sessionID: "session-1", role: "assistant" },
          },
        },
        {
          type: "message.part.delta",
          properties: {
            sessionID: "session-1",
            messageID: "assistant-1",
            partID: "text-1",
            field: "text",
            delta: "replacement complete",
          },
        },
        { type: "session.idle", properties: { sessionID: "session-1" } },
      ];
      const replacement = await collectSessionTurnEvents(session, "second work");
      expect(replacement).toEqual([
        expect.objectContaining({
          type: "turn_started",
          provider: "opencode",
          turnId: expect.stringMatching(/^opencode-turn-[0-9a-f-]+-1$/),
        }),
        expect.objectContaining({
          type: "timeline",
          provider: "opencode",
          turnId: expect.stringMatching(/^opencode-turn-[0-9a-f-]+-1$/),
          item: expect.objectContaining({
            type: "assistant_message",
            text: "replacement complete",
          }),
        }),
        expect.objectContaining({
          type: "turn_completed",
          provider: "opencode",
          turnId: expect.stringMatching(/^opencode-turn-[0-9a-f-]+-1$/),
        }),
      ]);
      expect(openCode.calls.sessionPromptAsync).toHaveLength(2);
    } finally {
      await session.close();
    }
  });
});
