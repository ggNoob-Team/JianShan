import { expect, test } from "vitest";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";

test("appendTimelineItem commits a visible event, emits its durable sequence, and persists before close", async () => {
  const cwd = await createTempDir("agent-manager-upstream-q70-wave201-", { cleanup: "manual" });
  const storage = new AgentStorage(`${cwd}/agents`, createTestLogger());
  const manager = new AgentManager({
    clients: { codex: createTestAgentClient("codex") },
    registry: storage,
    logger: createTestLogger(),
  });
  const agent = await manager.createAgent({ provider: "codex", cwd }, undefined, {
    workspaceId: "workspace-wave201",
  });
  const streamEvents: Array<{ itemType: string; seq?: number; epoch?: string }> = [];
  const unsubscribe = manager.subscribe(
    (event) => {
      if (event.type === "agent_stream" && event.event.type === "timeline") {
        streamEvents.push({
          itemType: event.event.item.type,
          seq: event.seq,
          epoch: event.epoch,
        });
      }
    },
    { agentId: agent.id, replayState: false },
  );

  try {
    const first = await manager.appendTimelineItem(agent.id, {
      type: "assistant_message",
      text: "durable append",
    });
    const second = await manager.appendTimelineItem(agent.id, {
      type: "notification",
      level: "info",
      message: "follow-up event",
    });

    expect({
      firstSeq: first.seq,
      secondSeq: second.seq,
      sameEpoch: first.epoch === second.epoch,
    }).toEqual({
      firstSeq: 1,
      secondSeq: 2,
      sameEpoch: true,
    });
    expect(await manager.getTimeline(agent.id)).toEqual([
      { type: "assistant_message", text: "durable append" },
      { type: "notification", level: "info", message: "follow-up event" },
    ]);
    expect(streamEvents).toEqual([
      { itemType: "assistant_message", seq: 1, epoch: first.epoch },
      { itemType: "notification", seq: 2, epoch: second.epoch },
    ]);

    await manager.closeAgent(agent.id);
    await storage.flush();
    await expect(storage.get(agent.id)).resolves.toMatchObject({ lastStatus: "closed" });
  } finally {
    unsubscribe();
    await manager.closeAgent(agent.id).catch(() => undefined);
    await manager.flush();
    await storage.flush();
    await removeTempDir(cwd);
  }
});
