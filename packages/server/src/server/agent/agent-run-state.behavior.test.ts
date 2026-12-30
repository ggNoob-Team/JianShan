import { describe, expect, test } from "vitest";

import type { AgentStreamEvent, AgentTimelineItem } from "./agent-sdk-types.js";
import { AgentRunState } from "./agent-run-state.js";

function assistantEvent(turnId: string, text: string): AgentStreamEvent {
  const item: AgentTimelineItem = { type: "assistant_message", text };
  return { type: "timeline", provider: "codex", turnId, item };
}

function isTurnCompleted(event: AgentStreamEvent): boolean {
  return event.type === "turn_completed";
}

describe("AgentRunState", () => {
  test("settles only the matching foreground token and leaves a newer run intact", async () => {
    const state = new AgentRunState();
    const first = state.createPendingRun("agent-1");
    const second = state.createPendingRun("agent-1");

    state.settleForegroundRun("agent-1", first.token);
    expect(state.getRun("agent-1")).toBe(second);
    expect(second.settled).toBe(false);

    state.settleForegroundRun("agent-1", second.token);
    await second.settledPromise;
    expect(state.hasRun("agent-1")).toBe(false);
    expect(second.settled).toBe(true);
  });

  test("does not settle an autonomous run on a stale terminal event", async () => {
    const state = new AgentRunState();
    const run = state.trackAutonomousRun("agent-1", "turn-current");

    state.settleTerminalRun("agent-1", "turn-stale");
    expect(state.getRun("agent-1")).toBe(run);
    expect(run.settled).toBe(false);

    state.settleTerminalRun("agent-1", "turn-current");
    await run.settledPromise;
    expect(state.getRun("agent-1")).toBeNull();
  });

  test("delivers a turn stream through its terminal event and then closes", async () => {
    const state = new AgentRunState();
    const stream = state.createTurnStream("turn-1");
    const agent = {
      foregroundTurnWaiters: new Set(stream.waiter ? [stream.waiter] : []),
      finalizedForegroundTurnIds: new Set<string>(),
    };
    const events: AgentStreamEvent[] = [];
    const consuming = (async () => {
      for await (const streamEvent of stream.events(isTurnCompleted)) {
        events.push(streamEvent);
      }
    })();

    state.notifyAgentWaiters(agent, assistantEvent("turn-1", "hello"));
    state.notifyAgentWaiters(
      agent,
      { type: "turn_completed", provider: "codex", turnId: "turn-1" },
      { terminal: true },
    );
    await consuming;

    expect(events).toEqual([
      assistantEvent("turn-1", "hello"),
      { type: "turn_completed", provider: "codex", turnId: "turn-1" },
    ]);
    expect(stream.waiter.settled).toBe(true);
  });
});
