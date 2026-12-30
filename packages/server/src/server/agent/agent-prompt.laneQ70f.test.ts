import { describe, expect, test } from "vitest";
import path from "node:path";
import { createTempDir } from "../../test-utils/temp-dir.js";

import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { AgentManager } from "./agent-manager.js";
import { startCreatedAgentInitialPrompt } from "./agent-prompt.js";
import { AgentStorage } from "./agent-storage.js";

async function createRoot(): Promise<string> {
  return createTempDir("paseo-agent-prompt-laneq70f-");
}

describe("agent prompt startup lane", () => {
  test("starts and waits for a created agent's initial prompt through the real manager", async () => {
    const cwd = await createRoot();
    const storage = new AgentStorage(path.join(cwd, "agents"), createTestLogger());
    const manager = new AgentManager({
      clients: { codex: createTestAgentClient("codex") },
      registry: storage,
      logger: createTestLogger(),
    });
    const agent = await manager.createAgent({ provider: "codex", cwd }, undefined, {
      workspaceId: undefined,
    });

    try {
      const refreshed = await startCreatedAgentInitialPrompt({
        agentManager: manager,
        agentStorage: storage,
        agentId: agent.id,
        prompt: "respond with exactly: initial",
        runOptions: { clientMessageId: "initial-message" },
        logger: createTestLogger(),
      });
      expect(refreshed.id).toBe(agent.id);

      await manager.waitForAgentEvent(agent.id);
      expect(manager.getAgent(agent.id)?.lifecycle).toBe("idle");
      expect(await manager.getTimeline(agent.id)).toContainEqual({
        type: "assistant_message",
        text: "initial",
      });
      expect(await manager.getTimeline(agent.id)).toContainEqual(
        expect.objectContaining({
          type: "user_message",
          text: "respond with exactly: initial",
          clientMessageId: "initial-message",
        }),
      );
    } finally {
      await manager.closeAgent(agent.id).catch(() => undefined);
      await manager.flush().catch(() => undefined);
      await storage.flush().catch(() => undefined);
    }
  });

  test("returns an existing snapshot without dispatching when the initial prompt is null", async () => {
    const cwd = await createRoot();
    const storage = new AgentStorage(path.join(cwd, "agents"), createTestLogger());
    const manager = new AgentManager({
      clients: { codex: createTestAgentClient("codex") },
      registry: storage,
      logger: createTestLogger(),
    });
    const agent = await manager.createAgent({ provider: "codex", cwd }, undefined, {
      workspaceId: undefined,
    });

    try {
      const result = await startCreatedAgentInitialPrompt({
        agentManager: manager,
        agentStorage: storage,
        agentId: agent.id,
        prompt: null,
        logger: createTestLogger(),
      });
      expect({
        id: result.id,
        lifecycle: result.lifecycle,
        timeline: await manager.getTimeline(agent.id),
      }).toEqual({
        id: agent.id,
        lifecycle: "idle",
        timeline: [],
      });
    } finally {
      await manager.closeAgent(agent.id).catch(() => undefined);
      await manager.flush().catch(() => undefined);
      await storage.flush().catch(() => undefined);
    }
  });
});
