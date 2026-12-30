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

test("runs a public prompt through AgentManager and exposes the provider echo", async () => {
  const client = new MemoryClient();
  const workdir = await createTempDir("agent-manager-wave255-");
  const managerInstance = manager(client);
  const agent = await managerInstance.createAgent({ provider: "memory", cwd: workdir }, undefined, {
    workspaceId: undefined,
  });
  const result = await managerInstance.runAgent(agent.id, "hello");
  expect(result).toMatchObject({ finalText: "echo:hello" });
  expect(client.sessions[0]?.prompts).toEqual([expect.objectContaining({ systemPrompt: "hello" })]);
  await managerInstance.closeAgent(agent.id);
});

test("persists an echoed timeline item and reloads it from the owned manager history", async () => {
  const client = new MemoryClient();
  const workdir = await createTempDir("agent-manager-wave255-");
  const managerInstance = manager(client);
  const agent = await managerInstance.createAgent({ provider: "memory", cwd: workdir }, undefined, {
    workspaceId: undefined,
  });
  await managerInstance.runAgent(agent.id, "persist this");
  expect(await managerInstance.getTimeline(agent.id)).toEqual([
    { type: "assistant_message", text: "echo:persist this", messageId: "reply-1" },
  ]);
  await managerInstance.closeAgent(agent.id);
});

test("cleans up a failed provider-history import without retaining partial history", async () => {
  const client = new MemoryClient();
  client.failHistory = true;
  const managerInstance = manager(client);
  await expect(
    managerInstance.resumeAgentFromPersistence(
      { provider: "memory", sessionId: "external" },
      { cwd: await createTempDir("agent-manager-wave255-") },
    ),
  ).rejects.toThrow("history storage unavailable");
  expect(managerInstance.getAgent("00000000-0000-4000-8000-000000000255")).toBeNull();
  expect(await managerInstance.hasStoredHistory("00000000-0000-4000-8000-000000000255")).toBe(
    false,
  );
});
