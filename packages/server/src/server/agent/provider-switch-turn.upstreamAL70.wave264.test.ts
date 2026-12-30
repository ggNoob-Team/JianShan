import { expect, test } from "vitest";

import { createStub } from "../test-utils/class-mocks.js";
import type { AgentStorage } from "./agent-storage.js";

import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTempDir } from "../../test-utils/temp-dir.js";
import { AgentManager } from "./agent-manager.js";
import type {
  AgentClient,
  AgentSession,
  AgentSessionConfig,
  AgentStreamEvent,
  AgentProvider,
} from "./agent-sdk-types.js";
import { runQueuedProviderSwitch, startProviderSwitchTurn } from "./provider-switch-turn.js";

class MemorySession implements AgentSession {
  readonly provider: AgentProvider;
  readonly capabilities = {
    supportsStreaming: true,
    supportsSessionPersistence: true,
    supportsDynamicModes: false,
    supportsMcpServers: false,
    supportsReasoningStream: true,
    supportsToolInvocations: true,
  };
  readonly id = "memory-session";
  private readonly listeners = new Set<(event: AgentStreamEvent) => void>();
  constructor(config: AgentSessionConfig) {
    this.provider = config.provider;
  }
  async startTurn(prompt: unknown): Promise<{ turnId: string }> {
    const turnId = "turn-memory";
    queueMicrotask(() => {
      for (const listener of this.listeners)
        listener({ type: "turn_started", provider: this.provider, turnId });
      for (const listener of this.listeners)
        listener({
          type: "timeline",
          provider: this.provider,
          item: { type: "assistant_message", text: `echo:${String(prompt)}` },
          turnId,
        });
      for (const listener of this.listeners)
        listener({ type: "turn_completed", provider: this.provider, turnId });
    });
    return { turnId };
  }
  async run(): Promise<{ sessionId: string; finalText: string; timeline: [] }> {
    return { sessionId: this.id, finalText: "", timeline: [] };
  }
  subscribe(listener: (event: AgentStreamEvent) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  async *streamHistory(): AsyncGenerator<AgentStreamEvent> {}
  async getRuntimeInfo() {
    return { provider: this.provider, sessionId: this.id, model: null, modeId: null };
  }
  async getAvailableModes() {
    return [];
  }
  async getCurrentMode() {
    return null;
  }
  async setMode() {}
  getPendingPermissions() {
    return [];
  }
  async respondToPermission() {}
  async interrupt() {}
  async close() {}
  describePersistence() {
    return { provider: this.provider, sessionId: this.id };
  }
}
class MemoryClient implements AgentClient {
  readonly capabilities = new MemorySession({ provider: "memory", cwd: "/memory" }).capabilities;
  constructor(readonly provider: AgentProvider) {}
  async isAvailable() {
    return true;
  }
  async createSession(config: AgentSessionConfig) {
    return new MemorySession(config);
  }
  async resumeSession(
    _handle: { provider: string; sessionId: string },
    config?: Partial<AgentSessionConfig>,
  ) {
    return new MemorySession({ provider: this.provider, cwd: config?.cwd ?? "/memory" });
  }
  async fetchCatalog() {
    return { models: [], modes: [] };
  }
}
function switchInput() {
  return {
    provider: "memory",
    model: "memory-model",
    modeId: "review",
    providerOptions: { effort: "high" },
  };
}

test("starts a provider switch and admits the first target-provider turn", async () => {
  const cwd = await createTempDir("provider-switch-wave264-");
  const manager = new AgentManager({
    clients: { other: new MemoryClient("other"), memory: new MemoryClient("memory") },
    logger: createTestLogger(),
    idFactory: () => "00000000-0000-4000-8000-000000000264",
  });
  const agent = await manager.createAgent({ provider: "other", cwd }, undefined, {
    workspaceId: undefined,
  });
  const result = await startProviderSwitchTurn({
    agentManager: manager,
    logger: createTestLogger(),
    agentId: agent.id,
    providerSwitch: switchInput(),
    prompt: "continue after switch",
    messageId: "message-1",
  });
  expect(result.agent.provider).toBe("memory");
  expect(result).toMatchObject({ disposition: "turn_started" });
  await manager.closeAgent(agent.id);
});

test("keeps the target provider after before-dispatch failure and recovers on retry", async () => {
  const cwd = await createTempDir("provider-switch-wave264-");
  const manager = new AgentManager({
    clients: { other: new MemoryClient("other"), memory: new MemoryClient("memory") },
    logger: createTestLogger(),
    idFactory: () => "00000000-0000-4000-8000-000000000265",
  });
  const agent = await manager.createAgent({ provider: "other", cwd }, undefined, {
    workspaceId: undefined,
  });
  await expect(
    startProviderSwitchTurn({
      agentManager: manager,
      logger: createTestLogger(),
      agentId: agent.id,
      providerSwitch: switchInput(),
      prompt: "first attempt",
      messageId: "message-2",
      beforeDispatch: async () => {
        throw new Error("before dispatch failed");
      },
    }),
  ).rejects.toThrow("before dispatch failed");
  expect(manager.getAgent(agent.id)?.provider).toBe("memory");
  await expect(
    startProviderSwitchTurn({
      agentManager: manager,
      logger: createTestLogger(),
      agentId: agent.id,
      providerSwitch: switchInput(),
      prompt: "retry",
      messageId: "message-3",
    }),
  ).resolves.toMatchObject({ disposition: "turn_started" });
  await manager.closeAgent(agent.id);
});

test("runs the queued provider-switch public path with a typed queue record", async () => {
  const cwd = await createTempDir("provider-switch-wave264-");
  const manager = new AgentManager({
    clients: { other: new MemoryClient("other"), memory: new MemoryClient("memory") },
    logger: createTestLogger(),
    idFactory: () => "00000000-0000-4000-8000-000000000266",
  });
  const agent = await manager.createAgent({ provider: "other", cwd }, undefined, {
    workspaceId: undefined,
  });
  const queued: Parameters<typeof runQueuedProviderSwitch>[0] = {
    agentManager: manager,
    agentStorage: createStub<AgentStorage>({}),
    agentId: agent.id,
    prompt: "queued switch",
    providerSwitch: switchInput(),
    messageId: "message-queued",
    idleOnly: true,
    admit: () => true,
    logger: createTestLogger(),
  };
  await expect(runQueuedProviderSwitch(queued)).resolves.toMatchObject({
    disposition: "turn_started",
  });
  expect(manager.getAgent(agent.id)?.provider).toBe("memory");
  await manager.closeAgent(agent.id);
});
