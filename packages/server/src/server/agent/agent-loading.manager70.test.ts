import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { afterEach, describe, expect, test } from "vitest";
import path from "node:path";

import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { AgentManager } from "./agent-manager.js";
import {
  AgentNotFoundError,
  ensureAgentLoaded,
  ensureUnarchivedAgentLoaded,
} from "./agent-loading.js";
import { AgentStorage, type StoredAgentRecord } from "./agent-storage.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => removeTempDir(directory)));
});

function storedRecord(id: string, overrides: Partial<StoredAgentRecord> = {}): StoredAgentRecord {
  return {
    id,
    provider: "codex",
    cwd: "/tmp",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-02T00:00:00.000Z",
    labels: { source: "manager70" },
    metadata: {},
    lastStatus: "closed",
    config: { modeId: "plan", model: "gpt-5.1" },
    ...overrides,
  };
}

async function fixture(): Promise<{ root: string; storage: AgentStorage }> {
  const root = await createTempDir("agent-loading-manager70-");
  temporaryDirectories.push(root);
  return {
    root,
    storage: new AgentStorage(path.join(root, "agents"), createTestLogger()),
  };
}

describe("storage-backed agent loading queue", () => {
  test("coalesces concurrent first loads into one live agent", async () => {
    const { root, storage } = await fixture();
    const agentId = "00000000-0000-4000-8000-000000000701";
    await storage.upsert(storedRecord(agentId, { cwd: root }));
    const manager = new AgentManager({
      clients: createTestAgentClients(),
      registry: storage,
      logger: createTestLogger(),
    });

    try {
      const [first, second] = await Promise.all([
        ensureAgentLoaded(agentId, {
          agentManager: manager,
          agentStorage: storage,
          logger: createTestLogger(),
        }),
        ensureAgentLoaded(agentId, {
          agentManager: manager,
          agentStorage: storage,
          logger: createTestLogger(),
        }),
      ]);

      expect(first).toBe(second);
      expect(manager.listAgents().map((agent) => agent.id)).toEqual([agentId]);
    } finally {
      await manager.closeAgent(agentId).catch(() => undefined);
      await manager.flush();
      await storage.flush();
    }
  });

  test("clears a failed initialization so a later retry reports the same missing record", async () => {
    const { storage } = await fixture();
    const manager = new AgentManager({
      clients: createTestAgentClients(),
      registry: storage,
      logger: createTestLogger(),
    });
    const deps = { agentManager: manager, agentStorage: storage, logger: createTestLogger() };
    const agentId = "00000000-0000-4000-8000-000000000702";

    await expect(ensureAgentLoaded(agentId, deps)).rejects.toBeInstanceOf(AgentNotFoundError);
    await expect(ensureAgentLoaded(agentId, deps)).rejects.toThrow(`Agent not found: ${agentId}`);
    expect(manager.listAgents()).toEqual([]);
  });

  test("rejects archived records before attempting to load their runtime", async () => {
    const { storage } = await fixture();
    const agentId = "00000000-0000-4000-8000-000000000703";
    await storage.upsert(
      storedRecord(agentId, {
        archivedAt: "2026-12-03T00:00:00.000Z",
      }),
    );
    const manager = new AgentManager({ logger: createTestLogger() });

    await expect(
      ensureUnarchivedAgentLoaded(agentId, {
        agentManager: manager,
        agentStorage: storage,
        logger: createTestLogger(),
      }),
    ).rejects.toThrow(`Agent is archived: ${agentId}`);
    expect(manager.listAgents()).toEqual([]);
  });
});
