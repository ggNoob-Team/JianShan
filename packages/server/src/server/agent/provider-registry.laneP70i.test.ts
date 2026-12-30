import { describe, expect, test, vi } from "vitest";
import type {
  AgentCapabilityFlags,
  AgentClient,
  AgentSession,
  FetchCatalogOptions,
  ProviderCatalog,
} from "./agent-sdk-types.js";
import { shutdownAgentClients } from "./provider-registry.js";
import { createTestLogger } from "../../test-utils/test-logger.js";

const capabilities: AgentCapabilityFlags = {
  supportsStreaming: true,
  supportsSessionPersistence: true,
  supportsDynamicModes: true,
  supportsMcpServers: false,
  supportsReasoningStream: true,
  supportsToolInvocations: true,
  supportsRewindConversation: false,
  supportsRewindFiles: false,
  supportsRewindBoth: false,
};

class ShutdownClient implements AgentClient {
  readonly provider = "mock" as const;
  readonly capabilities = capabilities;
  readonly shutdown = vi.fn<() => Promise<void>>();

  async createSession(): Promise<AgentSession> {
    throw new Error("not used");
  }

  async resumeSession(): Promise<AgentSession> {
    throw new Error("not used");
  }

  async fetchCatalog(_options: FetchCatalogOptions): Promise<ProviderCatalog> {
    throw new Error("not used");
  }

  async isAvailable(): Promise<boolean> {
    return false;
  }
}

describe("provider registry lifecycle cleanup", () => {
  test("shuts down every client and isolates one provider cleanup failure", async () => {
    const healthy = new ShutdownClient();
    const failed = new ShutdownClient();
    healthy.shutdown.mockResolvedValue(undefined);
    failed.shutdown.mockRejectedValue(new Error("runtime already closed"));

    await expect(
      shutdownAgentClients([healthy, failed], createTestLogger()),
    ).resolves.toBeUndefined();
    expect(healthy.shutdown).toHaveBeenCalledOnce();
    expect(failed.shutdown).toHaveBeenCalledOnce();
  });
});
