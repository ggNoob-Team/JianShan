import { describe, expect, test } from "vitest";
import type {
  AgentSnapshotPayload,
  HubExecutionAgentCreateRequest,
  HubExecutionAgentValidateRequest,
  SessionOutboundMessage,
} from "@getpaseo/protocol/messages";
import type {
  HubExecutionAgents,
  OwnedAgentEvent,
  OwnedAgentSnapshot,
} from "./daemon-executions.js";
import { HubExecutionController } from "./execution-controller.js";

class MemoryExecutionAgents implements HubExecutionAgents {
  readonly creates: string[] = [];
  readonly controls: string[] = [];
  private listener: ((event: OwnedAgentEvent) => void) | null = null;
  private readonly result: OwnedAgentSnapshot = {
    executionId: "execution-1",
    agent: { id: "agent-1", status: "running" } as AgentSnapshotPayload,
  };

  async create(input: { executionId: string }): Promise<OwnedAgentSnapshot> {
    this.creates.push(input.executionId);
    return this.result;
  }
  async control(input: { executionId: string }): Promise<void> {
    this.controls.push(input.executionId);
  }
  subscribe(listener: (event: OwnedAgentEvent) => void): () => void {
    this.listener = listener;
    return () => {
      this.listener = null;
    };
  }
  invalidateAuthority(): Promise<void> {
    return Promise.resolve();
  }
  emit(event: OwnedAgentEvent): void {
    this.listener?.(event);
  }
}

describe("upstream Hub execution controller", () => {
  test("rejects invalid create and control input without touching execution agents, then recovers", async () => {
    const agents = new MemoryExecutionAgents();
    const messages: SessionOutboundMessage[] = [];
    const controller = new HubExecutionController({
      agents,
      validateAgentConfiguration: async () => [],
      send: (message) => messages.push(message),
    });
    await controller.createAgent({
      type: "hub.execution.agent.create.request",
      requestId: "bad-create",
      executionId: " ",
      provider: "codex",
      cwd: "/workspace",
      prompt: "run",
    } satisfies HubExecutionAgentCreateRequest);
    await controller.controlExecution({
      type: "hub.execution.control.request",
      requestId: "bad-control",
      executionId: " ",
      action: "interrupt",
    });
    expect(agents.creates).toEqual([]);
    expect(agents.controls).toEqual([]);
    expect(messages).toEqual([
      expect.objectContaining({
        type: "hub.execution.agent.create.response",
        payload: expect.objectContaining({
          success: false,
          error: { code: "create_failed", message: "Hub agent executionId cannot be blank" },
        }),
      }),
      expect.objectContaining({
        type: "hub.execution.control.response",
        payload: expect.objectContaining({
          success: false,
          error: "Hub agent executionId cannot be blank",
        }),
      }),
    ]);

    await controller.createAgent({
      type: "hub.execution.agent.create.request",
      requestId: "good-create",
      executionId: "execution-1",
      provider: "codex",
      cwd: "/workspace",
      prompt: "run",
    } satisfies HubExecutionAgentCreateRequest);
    expect(agents.creates).toEqual(["execution-1"]);
  });

  test("drops stale validation and owned events after cleanup while preserving pre-cleanup responses", async () => {
    const agents = new MemoryExecutionAgents();
    const messages: SessionOutboundMessage[] = [];
    let releaseValidation: (() => void) | undefined;
    const controller = new HubExecutionController({
      agents,
      validateAgentConfiguration: async (
        _input: Omit<HubExecutionAgentValidateRequest, "type" | "requestId">,
      ) =>
        new Promise((resolve) => {
          releaseValidation = () => resolve([]);
        }),
      send: (message) => messages.push(message),
    });
    controller.setObserving(true);
    agents.emit({
      type: "update",
      executionId: "execution-1",
      agent: { id: "agent-1", status: "running" } as AgentSnapshotPayload,
    });
    expect(messages).toHaveLength(1);
    const validation = controller.validateAgent({
      type: "hub.execution.agent.validate.request",
      requestId: "validate",
      provider: "codex",
      cwd: "/workspace",
    });
    await Promise.resolve();
    const cleanup = controller.cleanup();
    releaseValidation!();
    await Promise.all([validation, cleanup]);
    agents.emit({
      type: "update",
      executionId: "execution-1",
      agent: { id: "agent-1", status: "closed" } as AgentSnapshotPayload,
    });
    expect(messages).toHaveLength(1);
    await controller.cleanup();
    expect(controller.isObserving).toBe(false);
  });
});
