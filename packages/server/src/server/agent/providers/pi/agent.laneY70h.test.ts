import { describe, expect, test } from "vitest";

import type { AgentSessionConfig, AgentStreamEvent } from "../../agent-sdk-types.js";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { PiRpcAgentClient } from "./agent.js";
import { FakePi } from "./test-utils/fake-pi.js";

function config(): AgentSessionConfig {
  return {
    provider: "pi",
    cwd: "/tmp/paseo-pi-lane-y70h",
    model: "openai/gpt-5.6",
    modeId: "default",
  };
}

function timeline(
  events: AgentStreamEvent[],
): Array<Extract<AgentStreamEvent, { type: "timeline" }>["item"]> {
  return events
    .filter(
      (event): event is Extract<AgentStreamEvent, { type: "timeline" }> =>
        event.type === "timeline",
    )
    .map((event) => event.item);
}

describe("Pi native event lifecycle", () => {
  test("projects retry notifications and tool updates before a successful completion", async () => {
    const pi = new FakePi();
    const session = await new PiRpcAgentClient({
      logger: createTestLogger(),
      runtime: pi,
    }).createSession(config());
    const runtime = pi.latestSession();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    const turn = await session.startTurn("inspect the retry result");
    runtime.emit({ type: "turn_start" });
    runtime.emit({
      type: "auto_retry_start",
      attempt: 1,
      maxAttempts: 2,
      delayMs: 10,
      errorMessage: "temporary",
    });
    runtime.emit({ type: "auto_retry_end", attempt: 1, success: true });
    runtime.emit({
      type: "tool_execution_start",
      toolCallId: "tool-1",
      toolName: "lookup",
      args: { query: "fixture" },
    });
    runtime.emit({
      type: "tool_execution_update",
      toolCallId: "tool-1",
      toolName: "lookup",
      partialResult: { status: "working" },
    });
    runtime.emit({
      type: "tool_execution_end",
      toolCallId: "tool-1",
      toolName: "lookup",
      result: { value: 42 },
      isError: false,
    });
    runtime.emit({
      type: "message_update",
      message: { role: "assistant", content: [], responseId: "response-1" },
      assistantMessageEvent: { type: "text_delta", delta: "ready" },
    });
    runtime.finishTurn();

    expect(events).toContainEqual(
      expect.objectContaining({ type: "turn_completed", provider: "pi", turnId: turn.turnId }),
    );
    expect(timeline(events)).toEqual([
      { type: "error", message: "Provider retry (attempt 1): temporary" },
      {
        type: "tool_call",
        callId: "tool-1",
        name: "lookup",
        status: "running",
        detail: { type: "unknown", input: { query: "fixture" }, output: null },
        error: null,
      },
      {
        type: "tool_call",
        callId: "tool-1",
        name: "lookup",
        status: "running",
        detail: { type: "unknown", input: { query: "fixture" }, output: { status: "working" } },
        error: null,
      },
      {
        type: "tool_call",
        callId: "tool-1",
        name: "lookup",
        status: "completed",
        detail: { type: "unknown", input: { query: "fixture" }, output: { value: 42 } },
        error: null,
      },
      { type: "assistant_message", text: "ready", messageId: "response-1" },
    ]);
    await session.close();
  });
});
