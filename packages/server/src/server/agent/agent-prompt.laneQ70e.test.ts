import { describe, expect, test } from "vitest";
import path from "node:path";
import { createTempDir } from "../../test-utils/temp-dir.js";

import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentMessages } from "../test-utils/agent-messages.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { AgentManager } from "./agent-manager.js";
import { sendPromptToAgent } from "./agent-prompt.js";
import { AgentStorage } from "./agent-storage.js";

async function createRoot(): Promise<string> {
  return createTempDir("paseo-agent-prompt-laneq70-");
}

describe("agent prompt orchestration lane", () => {
  test("merges the resolved source title, client message id, and session mode through a real manager", async () => {
    const cwd = await createRoot();
    const storage = new AgentStorage(path.join(cwd, "agents"), createTestLogger());
    const manager = new AgentManager({
      clients: { codex: createTestAgentClient("codex") },
      registry: storage,
      logger: createTestLogger(),
    });
    const source = await manager.createAgent({ provider: "codex", cwd }, undefined, {
      workspaceId: undefined,
      initialTitle: "Source Worker",
    });
    const agentMessages = createTestAgentMessages({
      agentManager: manager,
      agentStorage: storage,
      logger: createTestLogger(),
    });
    const target = await manager.createAgent({ provider: "codex", cwd }, undefined, {
      workspaceId: undefined,
      initialTitle: "Target Worker",
    });

    try {
      await expect(
        sendPromptToAgent({
          agentManager: manager,
          agentStorage: storage,
          agentMessages,
          agentId: target.id,
          prompt: "inspect the changed files",
          source: { kind: "agent-message", agentId: source.id },
          messageId: "message-laneq70e",
          sessionMode: "plan",
          logger: createTestLogger(),
        }),
      ).resolves.toMatchObject({ disposition: "turn_started" });
      await manager.waitForAgentEvent(target.id);

      const agentMessage = (await manager.getTimeline(target.id)).find(
        (item) => item.type === "tool_call" && item.name === "agent_message",
      );
      if (!agentMessage || agentMessage.type !== "tool_call" || !agentMessage.agentMessage) {
        throw new Error("expected the target timeline to contain the projected agent message");
      }
      expect(agentMessage).toMatchObject({
        callId: "paseo-agent-message:message-laneq70e",
        agentMessage: {
          event: "message",
          sender: { id: source.id, title: "Source Worker" },
          text: "inspect the changed files",
        },
      });
      expect(manager.getAgent(target.id)?.currentModeId).toBe("plan");
      expect(manager.getAgent(target.id)?.lifecycle).toBe("idle");
    } finally {
      await manager.closeAgent(target.id).catch(() => undefined);
      await manager.closeAgent(source.id).catch(() => undefined);
      await manager.flush().catch(() => undefined);
      await storage.flush().catch(() => undefined);
    }
  });

  test("does not revive an archived target for a prepared system prompt when unarchive is disabled", async () => {
    const cwd = await createRoot();
    const storage = new AgentStorage(path.join(cwd, "agents"), createTestLogger());
    const manager = new AgentManager({
      clients: { codex: createTestAgentClient("codex") },
      registry: storage,
      logger: createTestLogger(),
    });
    const target = await manager.createAgent({ provider: "codex", cwd }, undefined, {
      workspaceId: undefined,
    });
    const agentMessages = createTestAgentMessages({
      agentManager: manager,
      agentStorage: storage,
      logger: createTestLogger(),
    });
    await manager.archiveAgent(target.id);
    await manager.closeAgent(target.id);
    await storage.flush();

    try {
      await expect(
        sendPromptToAgent({
          agentManager: manager,
          agentStorage: storage,
          agentMessages,
          agentId: target.id,
          prompt: "system follow-up",
          unarchive: false,
          logger: createTestLogger(),
        }),
      ).resolves.toMatchObject({ disposition: "turn_started" });
      expect(manager.getAgent(target.id)).toBeNull();
      await expect(storage.get(target.id)).resolves.toMatchObject({
        archivedAt: expect.any(String),
      });
    } finally {
      await manager.closeAgent(target.id).catch(() => undefined);
      await manager.flush().catch(() => undefined);
      await storage.flush().catch(() => undefined);
    }
  });
});
