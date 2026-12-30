import { afterEach, describe, expect, test } from "vitest";
import { parentAddressLabels } from "@getpaseo/protocol/agent-labels";

import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { AgentManager } from "./agent-manager.js";

type AgentManagerConstructorOptions = ConstructorParameters<typeof AgentManager>[0];
import { AgentStorage } from "./agent-storage.js";

const roots: string[] = [];
const workspaceId = "workspace-aq70-wave192";
const archivedAt = "2026-12-30T00:00:00.000Z";

async function createHarness(options: {
  clients: NonNullable<AgentManagerConstructorOptions["clients"]>;
}): Promise<{ manager: AgentManager; storage: AgentStorage; cwd: string }> {
  const cwd = await createTempDir("paseo-agent-manager-upstreamAQ70-wave192-");
  roots.push(cwd);
  const storage = new AgentStorage(`${cwd}/agents`, createTestLogger());
  return {
    cwd,
    storage,
    manager: new AgentManager({
      clients: options.clients,
      registry: storage,
      logger: createTestLogger(),
    }),
  };
}

async function closeLiveAgents(manager: AgentManager): Promise<void> {
  for (const agent of manager.listAgents()) {
    await manager.closeAgent(agent.id).catch(() => undefined);
  }
  await manager.flush();
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeTempDir(root)));
});

describe("AgentManager upstream AQ70 Wave192", () => {
  test("archives a parent and its child, restores only the parent record, then reopens its history", async () => {
    const { manager, storage, cwd } = await createHarness({
      clients: {
        codex: createTestAgentClient("codex"),
        claude: createTestAgentClient("claude"),
      },
    });
    const parent = await manager.createAgent({ provider: "codex", cwd }, undefined, {
      workspaceId,
    });
    const child = await manager.createAgent({ provider: "claude", cwd }, undefined, {
      workspaceId,
      labels: parentAddressLabels({ agentId: parent.id, serverId: "local" }),
    });

    try {
      await manager.archiveAgent(parent.id, archivedAt);

      expect(manager.listAgents()).toEqual([]);
      expect(await storage.get(parent.id)).toMatchObject({
        id: parent.id,
        archivedAt,
        lastStatus: "closed",
      });
      expect(await storage.get(child.id)).toMatchObject({
        id: child.id,
        archivedAt,
        lastStatus: "closed",
        labels: parentAddressLabels({ agentId: parent.id, serverId: "local" }),
      });

      await expect(
        manager.unarchiveSnapshot(parent.id, { workspaceId: "workspace-aq70-restored" }),
      ).resolves.toBe(true);
      expect(await storage.get(parent.id)).toMatchObject({
        id: parent.id,
        archivedAt: null,
        workspaceId: "workspace-aq70-restored",
      });
      expect((await storage.get(child.id))?.archivedAt).toBe(archivedAt);

      const reopened = await manager.createAgentFromRecord(parent.id);
      expect({
        id: reopened.id,
        provider: reopened.provider,
        workspaceId: reopened.workspaceId,
      }).toEqual({
        id: parent.id,
        provider: "codex",
        workspaceId: "workspace-aq70-restored",
      });
      expect(manager.listAgents().map((agent) => agent.id)).toEqual([parent.id]);
    } finally {
      await closeLiveAgents(manager);
    }
  });

  test("switches a parent provider without disturbing a live child runtime or its ownership labels", async () => {
    const { manager, cwd } = await createHarness({
      clients: {
        codex: createTestAgentClient("codex"),
        claude: createTestAgentClient("claude"),
        opencode: createTestAgentClient("opencode"),
      },
    });
    const parent = await manager.createAgent({ provider: "codex", cwd }, undefined, {
      workspaceId,
    });
    const childLabels = parentAddressLabels({ agentId: parent.id, serverId: "local" });
    const child = await manager.createAgent({ provider: "opencode", cwd }, undefined, {
      workspaceId,
      labels: childLabels,
    });

    try {
      await manager.runAgent(parent.id, "respond with exactly: parent history");
      const switched = await manager.switchAgentProvider(parent.id, {
        toProvider: "claude",
        prompt: "continue on claude",
        messageId: "aq70-switch-parent",
      });

      expect({
        parentProvider: switched.agent.provider,
        childProvider: manager.getAgent(child.id)?.provider,
        childLabels: manager.getAgent(child.id)?.labels,
        liveIds: manager
          .listAgents()
          .map((agent) => agent.id)
          .sort(),
      }).toEqual({
        parentProvider: "claude",
        childProvider: "opencode",
        childLabels,
        liveIds: [child.id, parent.id].sort(),
      });
      expect(JSON.stringify(switched.handoffPrompt)).toContain("parent history");
    } finally {
      await closeLiveAgents(manager);
    }
  });

  test("removes a failed registration completely so the same id can be retried", async () => {
    let attempts = 0;
    const failingOnce = createTestAgentClient("codex", {
      beforeCreateSession: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("first session allocation failed");
      },
    });
    const { manager, storage, cwd } = await createHarness({ clients: { codex: failingOnce } });
    const agentId = "00000000-0000-4000-8000-000000001921";

    try {
      await expect(
        manager.createAgent({ provider: "codex", cwd }, agentId, { workspaceId }),
      ).rejects.toThrow("first session allocation failed");
      expect(manager.listAgents()).toEqual([]);
      await expect(storage.get(agentId)).resolves.toBeNull();

      const retried = await manager.createAgent({ provider: "codex", cwd }, agentId, {
        workspaceId,
      });
      expect({
        id: retried.id,
        provider: retried.provider,
        lifecycle: retried.lifecycle,
        attempts,
      }).toEqual({
        id: agentId,
        provider: "codex",
        lifecycle: "idle",
        attempts: 2,
      });
    } finally {
      await closeLiveAgents(manager);
    }
  });

  test("serializes concurrent archive and restore, leaving a reopenable restored record", async () => {
    const { manager, storage, cwd } = await createHarness({
      clients: { codex: createTestAgentClient("codex") },
    });
    const agent = await manager.createAgent({ provider: "codex", cwd }, undefined, { workspaceId });

    try {
      const archive = manager.archiveAgent(agent.id, archivedAt);
      const restore = manager.unarchiveSnapshot(agent.id, { workspaceId: "workspace-aq70-final" });

      await expect(archive).resolves.toEqual({ archivedAt });
      await expect(restore).resolves.toBe(true);
      expect(await storage.get(agent.id)).toMatchObject({
        id: agent.id,
        archivedAt: null,
        workspaceId: "workspace-aq70-final",
      });

      const reopened = await manager.createAgentFromRecord(agent.id);
      expect(reopened).toMatchObject({
        id: agent.id,
        provider: "codex",
        workspaceId: "workspace-aq70-final",
        lifecycle: "idle",
      });
    } finally {
      await closeLiveAgents(manager);
    }
  });
});
