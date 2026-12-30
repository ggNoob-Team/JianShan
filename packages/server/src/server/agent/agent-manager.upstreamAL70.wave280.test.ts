import { expect, test } from "vitest";

import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTempDir } from "../../test-utils/temp-dir.js";
import { AgentManager } from "./agent-manager.js";
import type {
  AgentClient,
  AgentPersistenceHandle,
  AgentProvider,
  AgentRunResult,
  AgentSession,
  AgentSessionConfig,
  AgentStreamEvent,
} from "./agent-sdk-types.js";

class MemorySession implements AgentSession {
  readonly provider: AgentProvider = "memory";
  readonly capabilities = {
    supportsStreaming: true,
    supportsSessionPersistence: true,
    supportsDynamicModes: false,
    supportsMcpServers: false,
    supportsReasoningStream: true,
    supportsToolInvocations: true,
  };
  readonly id: string;
  readonly prompts: AgentSessionConfig[] = [];
  private readonly listeners = new Set<(event: AgentStreamEvent) => void>();
  private sequence = 0;

  constructor(
    private readonly config: AgentSessionConfig,
    id = "memory-session",
  ) {
    this.id = id;
  }
  async run(prompt: string): Promise<AgentRunResult> {
    this.prompts.push({ ...this.config, systemPrompt: prompt });
    const turnId = `turn-${++this.sequence}`;
    this.emit({ type: "turn_started", provider: this.provider, turnId });
    this.emit({
      type: "timeline",
      provider: this.provider,
      item: {
        type: "assistant_message",
        text: `echo:${prompt}`,
        messageId: `reply-${this.sequence}`,
      },
      turnId,
    });
    this.emit({ type: "turn_completed", provider: this.provider, turnId });
    return {
      sessionId: this.id,
      finalText: `echo:${prompt}`,
      timeline: [
        { type: "assistant_message", text: `echo:${prompt}`, messageId: `reply-${this.sequence}` },
      ],
    };
  }
  async startTurn(prompt: unknown): Promise<{ turnId: string }> {
    this.prompts.push({ ...this.config, systemPrompt: String(prompt) });
    const turnId = `turn-${++this.sequence}`;
    setTimeout(() => {
      this.emit({ type: "turn_started", provider: this.provider, turnId });
      this.emit({
        type: "timeline",
        provider: this.provider,
        item: {
          type: "assistant_message",
          text: `echo:${String(prompt)}`,
          messageId: `reply-${this.sequence}`,
        },
        turnId,
      });
      this.emit({ type: "turn_completed", provider: this.provider, turnId });
    }, 0);
    return { turnId };
  }
  subscribe(listener: (event: AgentStreamEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private emit(event: AgentStreamEvent): void {
    for (const listener of this.listeners) listener(event);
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
  describePersistence(): AgentPersistenceHandle {
    return { provider: this.provider, sessionId: this.id };
  }
  async interrupt() {}
  async close() {}
}

class MemoryClient implements AgentClient {
  readonly provider = "memory";
  readonly capabilities = new MemorySession({ provider: "memory", cwd: "/tmp" }).capabilities;
  readonly sessions: MemorySession[] = [];
  failHistory = false;
  async isAvailable() {
    return true;
  }
  async createSession(config: AgentSessionConfig): Promise<AgentSession> {
    const session = new MemorySession(config);
    this.sessions.push(session);
    return session;
  }
  async resumeSession(
    _handle: AgentPersistenceHandle,
    config?: Partial<AgentSessionConfig>,
  ): Promise<AgentSession> {
    const session = new MemorySession({ provider: "memory", cwd: config?.cwd ?? "/tmp" });
    if (this.failHistory) {
      session.streamHistory = async function* () {
        yield {
          type: "timeline",
          provider: "memory",
          item: { type: "user_message", text: "partial" },
        } satisfies AgentStreamEvent;
        throw new Error("history storage unavailable");
      };
    }
    this.sessions.push(session);
    return session;
  }
  async fetchCatalog() {
    return { models: [], modes: [] };
  }
}

function manager(client: MemoryClient) {
  return new AgentManager({
    clients: { memory: client },
    logger: createTestLogger(),
    idFactory: () => "00000000-0000-4000-8000-000000000255",
  });
}

test("lists daemon background work and distinguishes an unknown agent", async () => {
  const workdir = await createTempDir("agent-manager-wave280-");
  const managerInstance = manager(new MemoryClient());
  const agent = await managerInstance.createAgent({ provider: "memory", cwd: workdir }, undefined, {
    workspaceId: undefined,
  });
  expect(() => managerInstance.listAgentBackgroundWork("missing-agent")).toThrow("Unknown agent");
  managerInstance.setDaemonBackgroundWork({
    agentId: agent.id,
    namespace: "heartbeat",
    id: "heartbeat-list",
    kind: "heartbeat",
    countsAsRunning: false,
    description: "List me",
    startedAt: "2026-12-30T12:00:00.000Z",
    stop: async () => undefined,
  });
  expect(managerInstance.listAgentBackgroundWork(agent.id)).toMatchObject([
    { id: "heartbeat:heartbeat-list", kind: "heartbeat", description: "List me" },
  ]);
  managerInstance.removeDaemonBackgroundWork({
    agentId: agent.id,
    namespace: "heartbeat",
    id: "heartbeat-list",
  });
  expect(managerInstance.listAgentBackgroundWork(agent.id)).toEqual([]);
  await managerInstance.closeAgent(agent.id);
});

test("requires automation permission before stopping daemon background work", async () => {
  const workdir = await createTempDir("agent-manager-wave280-");
  const stopped: string[] = [];
  const managerInstance = manager(new MemoryClient());
  const agent = await managerInstance.createAgent({ provider: "memory", cwd: workdir }, undefined, {
    workspaceId: undefined,
  });
  managerInstance.setDaemonBackgroundWork({
    agentId: agent.id,
    namespace: "heartbeat",
    id: "heartbeat-1",
    kind: "heartbeat",
    countsAsRunning: true,
    description: "Stop me",
    startedAt: "2026-12-30T12:00:00.000Z",
    stop: async () => {
      stopped.push("heartbeat:heartbeat-1");
    },
  });
  const [daemonItem] = managerInstance.listAgentBackgroundWork(agent.id);
  if (!daemonItem?.stopToken) throw new Error("Expected daemon background stop token");
  const stop = { agentId: agent.id, itemId: daemonItem.id, stopToken: daemonItem.stopToken };
  await expect(managerInstance.stopAgentBackgroundWork(stop)).rejects.toThrow(
    "Managing automation is required",
  );
  expect(stopped).toEqual([]);
  await managerInstance.stopAgentBackgroundWork({ ...stop, canManageAutomation: true });
  expect(stopped).toEqual(["heartbeat:heartbeat-1"]);
  await managerInstance.closeAgent(agent.id);
});

test("persists daemon background work and clears it without a live provider", async () => {
  const workdir = await createTempDir("agent-manager-wave280-");
  const managerInstance = manager(new MemoryClient());
  const agent = await managerInstance.createAgent({ provider: "memory", cwd: workdir }, undefined, {
    workspaceId: undefined,
  });
  const events: unknown[] = [];
  managerInstance.subscribe((event) => events.push(event));
  managerInstance.setDaemonBackgroundWork({
    agentId: agent.id,
    namespace: "heartbeat",
    id: "heartbeat-1",
    kind: "heartbeat",
    countsAsRunning: true,
    description: "Check build status",
    startedAt: "2026-12-30T12:00:00.000Z",
    stop: async () => undefined,
  });
  expect(managerInstance.getAgentBackgroundWorkSummary(agent.id)).toEqual({
    count: 1,

    heartbeatCount: 1,
  });
  expect(managerInstance.getAgentWaitingOn(agent.id)).toBe(1);
  expect(events).toContainEqual(
    expect.objectContaining({ type: "background_work", agentId: agent.id }),
  );
  managerInstance.removeDaemonBackgroundWork({
    agentId: agent.id,
    namespace: "heartbeat",
    id: "heartbeat-1",
  });
  expect(managerInstance.getAgentBackgroundWorkSummary(agent.id)).toBeUndefined();
  expect(managerInstance.getAgentWaitingOn(agent.id)).toBe(0);
  await managerInstance.closeAgent(agent.id);
});
