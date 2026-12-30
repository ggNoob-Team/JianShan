import { describe, expect, test } from "vitest";

import type { AgentStreamEvent } from "./agent-sdk-types.js";
import { AgentRunState, type ForegroundRunAgentState } from "./agent-run-state.js";

function terminalEvent(turnId: string): AgentStreamEvent {
  return { type: "turn_completed", provider: "codex", turnId };
}

function agentState(
  waiters: ForegroundRunAgentState["foregroundTurnWaiters"],
): ForegroundRunAgentState {
  return {
    foregroundTurnWaiters: waiters,
    finalizedForegroundTurnIds: new Set<string>(),
  };
}

describe("agent run queue boundaries", () => {
  test("clears a tracked run and resolves its waiter when the agent is canceled", async () => {
    const state = new AgentRunState();
    const run = state.trackAutonomousRun("agent-1", "turn-1");

    state.clearAgentRun("agent-1");

    await run.settledPromise;
    expect({ hasRun: state.hasRun("agent-1"), settled: run.settled }).toEqual({
      hasRun: false,
      settled: true,
    });
  });

  test("cancelWaiters emits one terminal event and clears every waiter", async () => {
    const state = new AgentRunState();
    const first = state.createTurnStream("turn-1");
    const second = state.createTurnStream("turn-2");
    const waiters = new Set([first.waiter, second.waiter]);
    const agent = agentState(waiters);
    const collect = async (stream: typeof first) => {
      const events: AgentStreamEvent[] = [];
      for await (const event of stream.events((candidate) => candidate.type === "turn_completed")) {
        events.push(event);
      }
      return events;
    };
    const firstEvents = collect(first);
    const secondEvents = collect(second);

    state.cancelWaiters(agent, (turnId) => terminalEvent(turnId));

    await Promise.all([first.waiter.settledPromise, second.waiter.settledPromise]);
    expect(await firstEvents).toEqual([terminalEvent("turn-1")]);
    expect(await secondEvents).toEqual([terminalEvent("turn-2")]);
    for (const waiter of waiters) {
      expect(waiter.settled).toBe(true);
    }
    expect(agent.foregroundTurnWaiters.size).toBe(0);
  });

  test("retains only the newest fifty finalized turns", () => {
    const state = new AgentRunState();
    const agent = agentState(new Set());

    for (let index = 1; index <= 51; index += 1) {
      state.rememberFinalizedTurn(agent, `turn-${index}`);
    }

    expect({
      size: agent.finalizedForegroundTurnIds.size,
      first: state.hasFinalizedTurn(agent, "turn-1"),
      second: state.hasFinalizedTurn(agent, "turn-2"),
      newest: state.hasFinalizedTurn(agent, "turn-51"),
    }).toEqual({ size: 50, first: false, second: true, newest: true });
  });
});
