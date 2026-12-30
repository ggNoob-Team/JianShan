import { describe, expect, test, vi } from "vitest";
import type { AgentPromptInput, AgentRunOptions, AgentStreamEvent } from "./agent-sdk-types.js";
import type { ActiveTurnSteerDispatchResult, ManagedAgent } from "./agent-manager.js";
import { startAgentRun, type AgentRunController } from "./agent-prompt.js";
import { StaleProviderSessionError } from "./stale-provider-session-error.js";
import { createTestLogger } from "../../test-utils/test-logger.js";

async function* emptyStream(): AsyncGenerator<AgentStreamEvent> {
  for (const event of [] as AgentStreamEvent[]) {
    yield event;
  }
}

class PromptController implements AgentRunController {
  outOfBand = false;
  streamCalls = 0;
  reloadCalls = 0;
  steerResult: ActiveTurnSteerDispatchResult = { status: "inactive" };
  throwStaleOnFirstStream = false;

  getAgent(_agentId: string): ManagedAgent | null {
    return null;
  }

  tryRunOutOfBand(
    _agentId: string,
    _prompt: AgentPromptInput,
    _options?: AgentRunOptions,
    onAccepted?: () => boolean | void | Promise<boolean | void>,
  ): Promise<boolean> {
    if (!this.outOfBand) return Promise.resolve(false);
    return Promise.resolve(onAccepted?.()).then((admitted) => admitted !== false);
  }

  hasInFlightRun(_agentId: string): boolean {
    return false;
  }

  async replaceAgentRun(
    _agentId: string,
    _prompt: AgentPromptInput,
    _options?: AgentRunOptions,
  ): Promise<AsyncGenerator<AgentStreamEvent>> {
    return emptyStream();
  }

  async steerOrReplaceActiveTurn(
    _agentId: string,
    _prompt: AgentPromptInput,
    _options?: AgentRunOptions,
  ): Promise<ActiveTurnSteerDispatchResult> {
    return this.steerResult;
  }

  streamAgent(
    _agentId: string,
    _prompt: AgentPromptInput,
    _options?: AgentRunOptions,
  ): AsyncGenerator<AgentStreamEvent> {
    this.streamCalls += 1;
    if (this.throwStaleOnFirstStream && this.streamCalls === 1) {
      throw new StaleProviderSessionError("stale-session");
    }
    return emptyStream();
  }

  async reloadAgentSession(_agentId: string): Promise<void> {
    this.reloadCalls += 1;
  }

  async reloadStalePluginSession(_agentId: string): Promise<void> {
    this.reloadCalls += 1;
  }
}

describe("agent prompt dispatch recovery", () => {
  test("dispatches out-of-band commands without touching the active stream", async () => {
    const controller = new PromptController();
    controller.outOfBand = true;
    const onDispatch = vi.fn();

    await expect(
      startAgentRun(controller, "agent-1", "/goal pause", createTestLogger(), { onDispatch }),
    ).resolves.toEqual({ disposition: "out_of_band" });
    expect(onDispatch).toHaveBeenCalledWith("out_of_band");
    expect(controller.streamCalls).toBe(0);
    expect(controller.reloadCalls).toBe(0);
  });

  test("reports an accepted active-turn steer without starting a replacement stream", async () => {
    const controller = new PromptController();
    controller.steerResult = { status: "steered" };
    const onDispatch = vi.fn();

    await expect(
      startAgentRun(controller, "agent-1", "continue", createTestLogger(), {
        activeTurnBehavior: "steer",
        onDispatch,
      }),
    ).resolves.toEqual({ disposition: "steered" });
    expect(onDispatch).toHaveBeenCalledWith("steered");
    expect(controller.streamCalls).toBe(0);
  });

  test("reloads a stale provider session and retries the same prompt", async () => {
    const controller = new PromptController();
    controller.throwStaleOnFirstStream = true;
    const onDispatch = vi.fn();

    await expect(
      startAgentRun(controller, "agent-1", "retry after plugin reload", createTestLogger(), {
        onDispatch,
      }),
    ).resolves.toMatchObject({ disposition: "turn_started" });
    await vi.waitFor(() => expect(controller.reloadCalls).toBe(2));
    expect(controller.streamCalls).toBe(2);
    expect(onDispatch).toHaveBeenCalledWith("turn_started");
  });
});
