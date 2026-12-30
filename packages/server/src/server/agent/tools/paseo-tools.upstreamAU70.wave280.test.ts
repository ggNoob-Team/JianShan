import { expect, test, vi } from "vitest";
import type { AgentSession, AgentTimelineItem } from "../agent-sdk-types.js";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { HostDirectory } from "@getpaseo/protocol/hosts";
import type { ManagedAgent } from "../agent-manager.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { createTestProjectConfigStore } from "../../../test-utils/project-config-store.js";
import { createPersistedWorkspaceRecord } from "../../workspace-registry.js";
import { AgentManager } from "../agent-manager.js";
import { AgentStorage } from "../agent-storage.js";
import { ProviderSnapshotManager } from "../provider-snapshot-manager.js";
import { createPaseoToolCatalog, type PaseoToolHostDependencies } from "./paseo-tools.js";

const now = "2026-12-30T00:00:00.000Z";
const callerId = "aaaaaaaa-0000-4000-8000-000000000001";
const workerId = "bbbbbbbb-0000-4000-8000-000000000002";
const peerId = "cccccccc-0000-4000-8000-000000000003";
const workspaceId = "workspace-memory";
const cwd = "/synthetic/paseo-tools";
const serverId = "srv-memory";
const actor = { clientId: "client-memory", clientName: "Memory operator" };

function managedAgent(id: string, title: string): ManagedAgent {
  const unexpected = () => {
    throw new Error("Unexpected provider invocation");
  };
  const session: AgentSession = {
    id,
    provider: "codex",
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: true,
    },
    run: unexpected,
    startTurn: unexpected,
    subscribe: unexpected,
    streamHistory: async function* () {},
    getRuntimeInfo: async () => ({ provider: "codex", sessionId: id }),
    getAvailableModes: async () => [],
    getCurrentMode: async () => "auto",
    setMode: unexpected,
    getPendingPermissions: () => [],
    respondToPermission: unexpected,
    describePersistence: () => null,
    interrupt: async () => {},
    close: async () => {},
  };
  return {
    id,
    provider: "codex",
    cwd,
    workspaceId,
    createdBy: actor,
    lifecycle: "idle",
    session,
    activeForegroundTurnId: null,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: true,
    },
    config: {
      provider: "codex",
      cwd,
      title,
      model: "memory-model",
      thinkingOptionId: "high",
      systemPrompt: "Synthetic test agent",
      providerOptions: { plan_mode: true },
    },
    createdAt: new Date(now),
    updatedAt: new Date(now),
    availableModes: [],
    currentModeId: "auto",
    pendingPermissions: new Map(),
    bufferedPermissionResolutions: new Map(),
    inFlightPermissionResponses: new Set(),
    policyAnsweredPermissions: new Set(),
    pendingTurnClaim: null,
    persistence: null,
    lastUserMessageAt: null,
    activeTurnId: null,
    activeTurnStartedAt: null,
    attention: { requiresAttention: false },
    foregroundTurnWaiters: new Set(),
    finalizedForegroundTurnIds: new Set(),
    unsubscribeSession: null,
    labels: {},
    metadata: {},
  };
}

function workspaceRegistry() {
  const workspace = createPersistedWorkspaceRecord({
    workspaceId,
    projectId: null,
    cwd,
    kind: "directory",
    displayName: "Synthetic workspace",
    createdAt: now,
    updatedAt: now,
  });
  return {
    get: async (id: string) => (id === workspaceId ? workspace : null),
    listActive: async () => [workspace],
    upsert: async () => undefined,
    update: async () => workspace,
  };
}

function createCatalog(
  manager: AgentManager,
  storage: AgentStorage,
  providerSnapshotManager: ProviderSnapshotManager,
  overrides: Partial<PaseoToolHostDependencies> = {},
) {
  const directory: HostDirectory = { self: { serverId, label: "Memory host" }, hosts: [] };
  const hosts = {
    directory: async () => directory,
    sharedDevices: async () => [],
    use<T>(_serverId: string, _action: (client: DaemonClient) => Promise<T>): Promise<T> {
      throw new Error("Unexpected remote host route");
    },
  };
  return createPaseoToolCatalog({
    logger: createTestLogger(),
    agentManager: manager,
    agentStorage: storage,
    providerSnapshotManager,
    projectConfigStore: createTestProjectConfigStore(),
    workspaceRegistry: workspaceRegistry(),
    hosts: () => hosts,
    serverId,
    ...overrides,
  });
}

function memoryAgents() {
  const manager = new AgentManager({ logger: createTestLogger() });
  const storage = new AgentStorage("/synthetic/not-opened", createTestLogger());
  const providers = new ProviderSnapshotManager({ logger: createTestLogger() });
  const caller = managedAgent(callerId, "Caller");
  const worker = managedAgent(workerId, "Review worker");
  worker.labels = { "paseo.parent-agent-id": callerId, team: "docs" };
  const peer = managedAgent(peerId, "Unrelated worker");
  peer.labels = { team: "infra" };
  const agents = [caller, worker, peer];
  vi.spyOn(manager, "listAgents").mockReturnValue(agents);
  vi.spyOn(manager, "getAgent").mockImplementation(
    (id) => agents.find((agent) => agent.id === id) ?? null,
  );
  vi.spyOn(storage, "get").mockResolvedValue(null);
  vi.spyOn(storage, "listActive").mockResolvedValue([]);
  return { manager, storage, providers, caller, worker, peer, agents };
}

test("list_agents applies query, labels, limit, and returns bounded public summaries", async () => {
  const { manager, storage, providers } = memoryAgents();
  try {
    const catalog = createCatalog(manager, storage, providers);
    const result = await catalog.executeTool("list_agents", {
      labels: { team: "docs" },
      includeBackground: false,
      limit: 1,
    });

    expect(result).toEqual({
      content: [],
      structuredContent: {
        agents: [
          {
            agentId: workerId,
            title: "",
            status: "idle",
            provider: "codex/memory-model",
            cwd,
            workspaceId,
            updatedAt: now,
            labels: { "paseo.parent-agent-id": callerId, team: "docs" },
          },
        ],
        totalCount: 1,
        hasMore: false,
        serverId,
      },
    });
  } finally {
    await providers.shutdown();
  }
});

test("get_agent_status projects a live snapshot and returns an actionable missing-agent error", async () => {
  const { manager, storage, providers, worker } = memoryAgents();
  try {
    const catalog = createCatalog(manager, storage, providers);
    const live = await catalog.executeTool("get_agent_status", { agentId: worker.id });
    expect(live.content).toEqual([]);
    expect(live.structuredContent).toEqual(
      expect.objectContaining({
        status: "idle",
        snapshot: expect.objectContaining({
          id: workerId,
          title: null,
          status: "idle",
          cwd,
          workspaceId,
        }),
      }),
    );

    await expect(
      catalog.executeTool("get_agent_status", { agentId: "missing-agent" }),
    ).resolves.toEqual({
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({ serverId, error: "Agent missing-agent not found" }),
        },
      ],
      structuredContent: { serverId, error: "Agent missing-agent not found" },
    });
  } finally {
    await providers.shutdown();
  }
});

test("get_agent_activity summarizes timeline entries and preserves missing-agent recovery", async () => {
  const { manager, storage, providers, worker } = memoryAgents();
  const timeline: AgentTimelineItem[] = [
    { type: "user_message", text: "Review the release notes" },
    { type: "assistant_message", text: "I found one missing heading." },
  ];
  vi.spyOn(manager, "getTimeline").mockResolvedValue(timeline);
  try {
    const catalog = createCatalog(manager, storage, providers);
    const result = await catalog.executeTool("get_agent_activity", {
      agentId: worker.id,
      limit: 1,
    });
    expect(result).toEqual({
      content: [],
      structuredContent: {
        agentId: workerId,
        updateCount: 2,
        currentModeId: "auto",
        content: "Showing 1 of 2 activities (limited to 1)\n\nI found one missing heading.",
        serverId,
      },
    });

    await expect(
      catalog.executeTool("get_agent_activity", { agentId: "unknown" }),
    ).resolves.toEqual({
      isError: true,
      content: [
        { type: "text", text: JSON.stringify({ serverId, error: "Agent not found: unknown" }) },
      ],
      structuredContent: { serverId, error: "Agent not found: unknown" },
    });
  } finally {
    await providers.shutdown();
  }
});

test("set_agent_mode retries after a lifecycle failure and returns the accepted mode", async () => {
  const { manager, storage, providers } = memoryAgents();
  const setMode = vi
    .spyOn(manager, "setAgentMode")
    .mockRejectedValueOnce(new Error("mode update temporarily unavailable"))
    .mockResolvedValue(null);
  try {
    const catalog = createCatalog(manager, storage, providers);

    await expect(
      catalog.executeTool("set_agent_mode", { agentId: callerId, modeId: "plan" }),
    ).rejects.toThrow("mode update temporarily unavailable");
    await expect(
      catalog.executeTool("set_agent_mode", { agentId: callerId, modeId: "plan" }),
    ).resolves.toEqual({
      content: [],
      structuredContent: { success: true, newMode: "plan" },
    });
    expect(setMode).toHaveBeenCalledTimes(2);
    expect(setMode).toHaveBeenNthCalledWith(1, callerId, "plan", undefined);
  } finally {
    await providers.shutdown();
  }
});
