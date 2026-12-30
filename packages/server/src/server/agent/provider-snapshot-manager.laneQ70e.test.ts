import { describe, expect, test } from "vitest";

import { createTestLogger } from "../../test-utils/test-logger.js";
import type {
  AgentCapabilityFlags,
  AgentClient,
  AgentModelDefinition,
  AgentProvider,
  FetchCatalogOptions,
} from "./agent-sdk-types.js";
import { ProviderSnapshotManager } from "./provider-snapshot-manager.js";

const CAPABILITIES: AgentCapabilityFlags = {
  supportsStreaming: false,
  supportsSessionPersistence: false,
  supportsDynamicModes: false,
  supportsMcpServers: false,
  supportsReasoningStream: false,
  supportsToolInvocations: false,
  supportsRewindConversation: false,
  supportsRewindFiles: false,
  supportsRewindBoth: false,
};

function createCatalogClient(
  provider: AgentProvider,
  models: AgentModelDefinition[],
  onShutdown?: () => void,
): AgentClient {
  return {
    provider,
    capabilities: CAPABILITIES,
    async createSession() {
      throw new Error("session creation is not part of this snapshot fixture");
    },
    async resumeSession() {
      throw new Error("session resume is not part of this snapshot fixture");
    },
    async fetchCatalog(_options: FetchCatalogOptions) {
      return { models, modes: [{ id: "default", label: "Default" }] };
    },
    async isAvailable() {
      return true;
    },
    async shutdown() {
      onShutdown?.();
    },
  } satisfies AgentClient;
}

function createManager(client: AgentClient): ProviderSnapshotManager {
  return new ProviderSnapshotManager({
    logger: createTestLogger(),
    providerOverrides: {
      claude: { enabled: false },
      copilot: { enabled: false },
      opencode: { enabled: false },
      pi: { enabled: false },
    },
    extraClients: { codex: client },
  });
}

describe("ProviderSnapshotManager model and configuration lane", () => {
  test("publishes selectable model snapshots and resolves the negotiated default without refetching", async () => {
    let fetchCount = 0;
    const client = createCatalogClient("codex", [
      {
        provider: "codex",
        id: "gpt-5.4",
        label: "GPT-5.4",
        isDefault: true,
      },
      {
        provider: "codex",
        id: "hidden",
        label: "Hidden",
        isSelectable: false,
      },
    ]);
    const countingClient: AgentClient = {
      ...client,
      async fetchCatalog(options) {
        fetchCount += 1;
        return client.fetchCatalog(options);
      },
    };
    const manager = createManager(countingClient);

    try {
      await expect(manager.getProvider({ provider: "codex", wait: true })).resolves.toMatchObject({
        provider: "codex",
        status: "ready",
        models: [
          { id: "gpt-5.4", provider: "codex", label: "GPT-5.4", isDefault: true },
          { id: "hidden", provider: "codex", label: "Hidden", isSelectable: false },
        ],
      });
      await expect(manager.listModels({ provider: "codex", wait: true })).resolves.toEqual([
        { provider: "codex", id: "gpt-5.4", label: "GPT-5.4", isDefault: true },
      ]);
      await expect(
        manager.resolveDefaultModel({ provider: "codex", requestedModel: "  " }),
      ).resolves.toBe("gpt-5.4");
      expect(fetchCount).toBe(1);
    } finally {
      await manager.shutdown();
      manager.destroy();
    }
  });

  test("keeps a prepared provider configuration transactional until commit and cleans the client once", async () => {
    let shutdownCount = 0;
    const manager = createManager(
      createCatalogClient(
        "codex",
        [{ provider: "codex", id: "configured", label: "Configured" }],
        () => {
          shutdownCount += 1;
        },
      ),
    );

    try {
      const prepared = manager.prepareMutableProviderConfig({ codex: { enabled: false } });
      expect(manager.getAgentManagerProviderState().providerDefinitions.codex).toMatchObject({
        enabled: true,
      });

      prepared.commit();
      expect(manager.getAgentManagerProviderState().providerDefinitions.codex).toMatchObject({
        enabled: false,
      });
      await expect(manager.getProvider({ provider: "codex" })).resolves.toMatchObject({
        provider: "codex",
        enabled: false,
      });

      await manager.shutdown();
      expect(shutdownCount).toBe(1);
    } finally {
      manager.destroy();
    }
  });
});
