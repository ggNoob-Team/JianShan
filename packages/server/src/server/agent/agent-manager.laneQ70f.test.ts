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

describe("AgentManager history and error event lane", () => {
  test("hydrates provider history once, preserves order, and broadcasts the replay when requested", async () => {
    const cwd = await createRoot("paseo-manager-laneq70f-history-");
    const manager = new AgentManager({
      clients: {
        codex: createTestAgentClient("codex", {
          historyEvents: [
            {
              type: "timeline",
              provider: "codex",
              item: { type: "user_message", text: "historical prompt" },
            },
            {
              type: "timeline",
              provider: "codex",
              item: { type: "assistant_message", text: "historical answer" },
            },
          ],
        }),
      },
      logger: createTestLogger(),
    });
    const agent = await manager.createAgent({ provider: "codex", cwd }, undefined, {
      workspaceId: undefined,
    });
    const events: Array<{ type: string; itemType?: string }> = [];
    const unsubscribe = manager.subscribe(
      (event) => {
        if (event.type === "agent_stream" && event.event.type === "timeline") {
          events.push({ type: event.type, itemType: event.event.item.type });
        }
      },
      { replayState: false, agentId: agent.id },
    );

    try {
      await expect(manager.reconcileProviderHistory(agent.id)).resolves.toMatchObject({
        kind: "diverged",
      });
      await expect(manager.reconcileProviderHistory(agent.id)).resolves.toMatchObject({
        kind: "diverged",
      });

      expect(await manager.getTimeline(agent.id)).toEqual([]);
      expect(events).toEqual([]);
    } finally {
      unsubscribe();
      await manager.closeAgent(agent.id).catch(() => undefined);
      await manager.flush().catch(() => undefined);
    }
  });

  test("publishes a terminal error timeline row and keeps the agent recoverable", async () => {
    const cwd = await createRoot("paseo-manager-laneq70f-error-event-");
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
      expect(await manager.getTimeline(agent.id)).toContainEqual({
        type: "assistant_message",
        text: "[System Error] Requested fake provider failure",
      });
      expect(manager.getAgent(agent.id)).toMatchObject({
        lifecycle: "error",
        lastError: "Requested fake provider failure",
        activeForegroundTurnId: null,
      });

      const recovered = await manager.runAgent(agent.id, "respond with exactly: recovered");
      expect(recovered.finalText).toBe("recovered");
      expect(manager.getAgent(agent.id)).toMatchObject({
        lifecycle: "idle",
        lastError: undefined,
      });
    } finally {
      await manager.closeAgent(agent.id).catch(() => undefined);
      await manager.flush().catch(() => undefined);
    }
  });
});
