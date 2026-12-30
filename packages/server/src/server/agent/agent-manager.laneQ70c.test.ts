import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { afterEach, describe, expect, test } from "vitest";
import path from "node:path";

import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage, type StoredAgentRecord } from "./agent-storage.js";
import type {
  AgentClient,
  AgentPersistenceHandle,
  AgentResumeSessionOptions,
} from "./agent-sdk-types.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeTempDir(root)));
});

function persistenceHandle(cwd: string, sessionId = "lane-q-session"): AgentPersistenceHandle {
  return {
    provider: "codex",
    sessionId,
    metadata: {
      provider: "codex",
      cwd,
      model: "gpt-5.4",
      modeId: "plan",
    },
  };
}

function storedRecord(id: string, cwd: string): StoredAgentRecord {
  return {
    id,
    provider: "codex",
    cwd,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-02T00:00:00.000Z",
    labels: { source: "lane-q" },
    metadata: {},
    lastStatus: "closed",
    config: { model: "gpt-5.4", modeId: "plan" },
    persistence: {
      provider: "codex",
      sessionId: "archived-session",
    },
    archivedAt: "2026-12-03T00:00:00.000Z",
  };
}

class ResumeCaptureClient implements AgentClient {
  private readonly delegate = createTestAgentClient("codex");
  readonly provider = this.delegate.provider;
  readonly capabilities = this.delegate.capabilities;
  readonly resumeCalls: Array<Parameters<AgentClient["resumeSession"]>> = [];

  createSession(
    ...args: Parameters<AgentClient["createSession"]>
  ): ReturnType<AgentClient["createSession"]> {
    return this.delegate.createSession(...args);
  }

  resumeSession(
    ...args: Parameters<AgentClient["resumeSession"]>
  ): ReturnType<AgentClient["resumeSession"]> {
    this.resumeCalls.push(args);
    return this.delegate.resumeSession(...args);
  }

  fetchCatalog(
    ...args: Parameters<AgentClient["fetchCatalog"]>
  ): ReturnType<AgentClient["fetchCatalog"]> {
    return this.delegate.fetchCatalog(...args);
  }

  isAvailable(
    ...args: Parameters<AgentClient["isAvailable"]>
  ): ReturnType<AgentClient["isAvailable"]> {
    return this.delegate.isAvailable(...args);
  }
}

class UnavailableResumeClient extends ResumeCaptureClient {
  override async isAvailable(): Promise<boolean> {
    return false;
  }
}

async function createRoot(prefix: string): Promise<string> {
  const root = await createTempDir(prefix);
  roots.push(root);
  return root;
}

describe("AgentManager resume and foreground lifecycle lane", () => {
  test("resumes durable metadata, publishes state, and persists the supplied last-user timestamp", async () => {
    const cwd = await createRoot("paseo-manager-laneq-resume-");
    const storage = new AgentStorage(path.join(cwd, "agents"), createTestLogger());
    const client = new ResumeCaptureClient();
    const manager = new AgentManager({
      clients: { codex: client },
      registry: storage,
      logger: createTestLogger(),
    });
    const events: Array<{ type: string; lifecycle?: string; id?: string }> = [];
    const unsubscribe = manager.subscribe(
      (event) => {
        if (event.type === "agent_state") {
          events.push({ type: event.type, lifecycle: event.agent.lifecycle, id: event.agent.id });
        }
      },
      { replayState: false },
    );
    const agentId = "00000000-0000-4000-8000-000000000801";
    const createdAt = new Date("2026-12-04T01:02:03.000Z");
    const updatedAt = new Date("2026-12-05T01:02:03.000Z");
    const lastUserMessageAt = new Date("2026-12-06T01:02:03.000Z");
    const attentionTimestamp = new Date("2026-12-07T01:02:03.000Z");

    try {
      const resumed = await manager.resumeAgentFromPersistence(
        persistenceHandle(cwd),
        { systemPrompt: "resume prompt" },
        agentId,
        {
          createdAt,
          updatedAt,
          lastUserMessageAt,
          labels: { surface: "mobile" },
          workspaceId: "workspace-laneq",
          owner: { kind: "daemon", daemonId: "daemon-laneq", executionId: "execution-laneq" },
          createdBy: { clientId: "client-laneq", clientName: "Tablet" },
          attention: {
            requiresAttention: true,
            attentionReason: "finished",
            attentionTimestamp,
          },
        },
        { purpose: "interactive" },
      );

      expect({
        id: resumed.id,
        lifecycle: resumed.lifecycle,
        createdAt: resumed.createdAt,
        updatedAt: resumed.updatedAt,
        lastUserMessageAt: resumed.lastUserMessageAt,
        labels: resumed.labels,
        workspaceId: resumed.workspaceId,
        owner: resumed.owner,
        createdBy: resumed.createdBy,
        attention: resumed.attention,
        systemPrompt: resumed.config.systemPrompt,
      }).toEqual({
        id: agentId,
        lifecycle: "idle",
        createdAt,
        updatedAt,
        lastUserMessageAt,
        labels: { surface: "mobile" },
        workspaceId: "workspace-laneq",
        owner: { kind: "daemon", daemonId: "daemon-laneq", executionId: "execution-laneq" },
        createdBy: { clientId: "client-laneq", clientName: "Tablet" },
        attention: {
          requiresAttention: true,
          attentionReason: "finished",
          attentionTimestamp,
        },
        systemPrompt: "resume prompt",
      });

      const resumeCall = client.resumeCalls[0];
      if (!resumeCall) {
        throw new Error("expected one resume call");
      }
      expect(resumeCall[3]).toEqual({ purpose: "interactive" } satisfies AgentResumeSessionOptions);
      expect(events).toContainEqual({ type: "agent_state", lifecycle: "idle", id: agentId });

      await manager.flush();
      await storage.flush();
      await expect(storage.get(agentId)).resolves.toMatchObject({
        lastUserMessageAt: lastUserMessageAt.toISOString(),
        labels: { surface: "mobile" },
        workspaceId: "workspace-laneq",
      });
    } finally {
      unsubscribe();
      await manager.closeAgent(agentId).catch(() => undefined);
      await manager.flush().catch(() => undefined);
      await storage.flush().catch(() => undefined);
      expect(manager.subscriptionCount()).toBe(0);
    }
  });

  test("forces archived persistence resumes into history mode and removes the live session cleanly", async () => {
    const cwd = await createRoot("paseo-manager-laneq-history-");
    const storage = new AgentStorage(path.join(cwd, "agents"), createTestLogger());
    const agentId = "00000000-0000-4000-8000-000000000802";
    await storage.upsert(storedRecord(agentId, cwd));
    const client = new ResumeCaptureClient();
    const manager = new AgentManager({
      clients: { codex: client },
      registry: storage,
      logger: createTestLogger(),
    });

    try {
      const resumed = await manager.resumeAgentFromPersistence(
        persistenceHandle(cwd, "archived-session"),
        undefined,
        agentId,
        undefined,
        { purpose: "interactive" },
      );
      const resumeCall = client.resumeCalls[0];
      if (!resumeCall) {
        throw new Error("expected one resume call");
      }

      expect({
        id: resumed.id,
        lifecycle: resumed.lifecycle,
        purpose: resumeCall[3]?.purpose,
      }).toEqual({
        id: agentId,
        lifecycle: "idle",
        purpose: "history",
      });

      await manager.closeAgent(agentId);
      expect(manager.getAgent(agentId)).toBeNull();
      await storage.flush();
      await expect(storage.get(agentId)).resolves.toMatchObject({ lastStatus: "closed" });
    } finally {
      await manager.closeAgent(agentId).catch(() => undefined);
      await manager.flush().catch(() => undefined);
      await storage.flush().catch(() => undefined);
    }
  });

  test("reports an unavailable resume provider without registering a partial agent", async () => {
    const cwd = await createRoot("paseo-manager-laneq-unavailable-");
    const client = new UnavailableResumeClient();
    const manager = new AgentManager({ clients: { codex: client }, logger: createTestLogger() });
    const agentId = "00000000-0000-4000-8000-000000000803";

    await expect(
      manager.resumeAgentFromPersistence(persistenceHandle(cwd), undefined, agentId),
    ).rejects.toThrow("Provider 'codex' is not available");
    expect(manager.listAgents()).toEqual([]);
    expect(client.resumeCalls).toEqual([]);
    await manager.flush();
  });

  test("queues duplicate foreground admission behind the active turn and settles cancellation", async () => {
    const cwd = await createRoot("paseo-manager-laneq-cancel-");
    const manager = new AgentManager({
      clients: { codex: createTestAgentClient("codex") },
      logger: createTestLogger(),
    });
    const agent = await manager.createAgent({ provider: "codex", cwd }, undefined, {
      workspaceId: undefined,
    });
    const states: string[] = [];
    const unsubscribe = manager.subscribe(
      (event) => {
        if (event.type === "agent_state" && event.agent.id === agent.id) {
          states.push(event.agent.lifecycle);
        }
      },
      { replayState: false, agentId: agent.id },
    );

    try {
      const activeRun = manager.runAgent(agent.id, "sleep");
      await manager.waitForAgentRunStart(agent.id);
      expect(manager.getAgent(agent.id)?.lifecycle).toBe("running");

      await expect(manager.runAgent(agent.id, "second prompt")).rejects.toThrow(
        `Agent ${agent.id} already has an active run`,
      );
      const cancellations = await Promise.all([
        manager.cancelAgentRun(agent.id),
        manager.cancelAgentRun(agent.id),
      ]);
      expect(cancellations).toEqual([{ status: "settled" }, { status: "not_running" }]);
      await expect(activeRun).resolves.toMatchObject({ canceled: true });
      expect(manager.getAgent(agent.id)?.lifecycle).toBe("idle");
      expect(states).toContain("running");
      expect(states.at(-1)).toBe("idle");
    } finally {
      unsubscribe();
      await manager.closeAgent(agent.id).catch(() => undefined);
      await manager.flush().catch(() => undefined);
    }
  });

  test("recovers from a provider turn failure on the next run and closes the session", async () => {
    const cwd = await createRoot("paseo-manager-laneq-error-");
    const manager = new AgentManager({
      clients: { codex: createTestAgentClient("codex") },
      logger: createTestLogger(),
    });
    const agent = await manager.createAgent({ provider: "codex", cwd }, undefined, {
      workspaceId: undefined,
    });

    try {
      await expect(manager.runAgent(agent.id, "emit a turn failure")).rejects.toThrow(
        "Requested fake provider failure",
      );
      expect({
        lifecycle: manager.getAgent(agent.id)?.lifecycle,
        lastError: manager.getAgent(agent.id)?.lastError,
        inFlight: manager.hasInFlightRun(agent.id),
      }).toEqual({
        lifecycle: "error",
        lastError: "Requested fake provider failure",
        inFlight: false,
      });

      const recovered = await manager.runAgent(agent.id, "respond with exactly: recovered");
      expect({
        finalText: recovered.finalText,
        canceled: recovered.canceled,
        lifecycle: manager.getAgent(agent.id)?.lifecycle,
        lastError: manager.getAgent(agent.id)?.lastError,
      }).toEqual({
        finalText: "recovered",
        canceled: false,
        lifecycle: "idle",
        lastError: undefined,
      });
    } finally {
      await manager.closeAgent(agent.id).catch(() => undefined);
      await manager.flush().catch(() => undefined);
    }
  });
});
