import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { afterEach, describe, expect, test } from "vitest";

import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { AgentManager } from "./agent-manager.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeTempDir(root)));
});

async function createRoot(prefix: string): Promise<string> {
  const root = await createTempDir(prefix);
  roots.push(root);
  return root;
}

describe("AgentManager multi-client lifecycle lane", () => {
  test("rejects concurrent creation for an existing id and keeps the first provider resident", async () => {
    const cwd = await createRoot("paseo-manager-laneq70e-switch-");
    const manager = new AgentManager({
      clients: {
        codex: createTestAgentClient("codex"),
        claude: createTestAgentClient("claude"),
      },
      logger: createTestLogger(),
    });
    const agentId = "00000000-0000-4000-8000-000000000901";

    try {
      const [codex, claude] = await Promise.allSettled([
        manager.createAgent({ provider: "codex", cwd }, agentId, { workspaceId: undefined }),
        manager.createAgent({ provider: "claude", cwd }, agentId, { workspaceId: undefined }),
      ]);

      expect(codex).toEqual({
        status: "fulfilled",
        value: expect.objectContaining({ id: agentId, provider: "codex", lifecycle: "idle" }),
      });
      expect(claude).toEqual({
        status: "rejected",
        reason: expect.objectContaining({
          message: `Agent with id ${agentId} already exists`,
        }),
      });
      expect(manager.listAgents()).toHaveLength(1);
      expect(manager.getAgent(agentId)).toMatchObject({
        id: agentId,
        provider: "codex",
        lifecycle: "idle",
      });
    } finally {
      await manager.closeAgent(agentId).catch(() => undefined);
      await manager.flush().catch(() => undefined);
    }
  });

  test("contains a provider startup failure and still admits a different configured client", async () => {
    const cwd = await createRoot("paseo-manager-laneq70e-error-");
    const failingCodex = createTestAgentClient("codex", {
      beforeCreateSession: async () => {
        throw new Error("codex startup failed");
      },
    });
    const manager = new AgentManager({
      clients: {
        codex: failingCodex,
        claude: createTestAgentClient("claude"),
      },
      logger: createTestLogger(),
    });
    const failedId = "00000000-0000-4000-8000-000000000902";
    const healthyId = "00000000-0000-4000-8000-000000000903";

    try {
      await expect(
        manager.createAgent({ provider: "codex", cwd }, failedId, { workspaceId: undefined }),
      ).rejects.toThrow("codex startup failed");
      expect(manager.getAgent(failedId)).toBeNull();
      expect(manager.listAgents()).toEqual([]);

      const healthy = await manager.createAgent({ provider: "claude", cwd }, healthyId, {
        workspaceId: undefined,
      });
      expect({ id: healthy.id, provider: healthy.provider, lifecycle: healthy.lifecycle }).toEqual({
        id: healthyId,
        provider: "claude",
        lifecycle: "idle",
      });
    } finally {
      await manager.closeAgent(healthyId).catch(() => undefined);
      await manager.closeAgent(failedId).catch(() => undefined);
      await manager.flush().catch(() => undefined);
    }
  });
});
