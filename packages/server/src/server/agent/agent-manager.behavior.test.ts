import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { afterEach, describe, expect, test } from "vitest";

import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { AgentManager } from "./agent-manager.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeTempDir(root)));
});

describe("AgentManager foreground lifecycle", () => {
  test("persists a completed foreground turn and returns to idle", async () => {
    const cwd = await createTempDir("paseo-agent-manager-behavior-");
    roots.push(cwd);
    const manager = new AgentManager({
      clients: { codex: createTestAgentClient("codex") },
      logger: createTestLogger(),
    });
    const agent = await manager.createAgent({ provider: "codex", cwd }, undefined, {
      workspaceId: undefined,
    });

    const events = [];
    for await (const event of manager.streamAgent(agent.id, "respond with exactly: state saved")) {
      events.push(event);
    }

    expect(events.some((event) => event.type === "turn_started")).toBe(true);
    expect(events.some((event) => event.type === "turn_completed")).toBe(true);
    expect(manager.getAgent(agent.id)?.lifecycle).toBe("idle");
    expect(await manager.getTimeline(agent.id)).toContainEqual({
      type: "assistant_message",
      text: "state saved",
    });

    await manager.closeAgent(agent.id);
  });

  test("records provider failure and releases the foreground run", async () => {
    const cwd = await createTempDir("paseo-agent-manager-failure-");
    roots.push(cwd);
    const manager = new AgentManager({
      clients: { codex: createTestAgentClient("codex") },
      logger: createTestLogger(),
    });
    const agent = await manager.createAgent({ provider: "codex", cwd }, undefined, {
      workspaceId: undefined,
    });

    const events = [];
    for await (const event of manager.streamAgent(agent.id, "emit a turn failure")) {
      events.push(event);
    }

    expect(events).toContainEqual(
      expect.objectContaining({ type: "turn_failed", error: "Requested fake provider failure" }),
    );
    expect(manager.getAgent(agent.id)?.activeForegroundTurnId).toBeNull();
    expect(manager.getAgent(agent.id)?.lastError).toContain("Requested fake provider failure");

    await manager.closeAgent(agent.id);
  });
});
