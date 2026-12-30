import { expect, test } from "vitest";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";

test("runs an accepted out-of-band command without allocating a foreground turn", async () => {
  const cwd = await createTempDir("agent-manager-upstream-q70-wave210-", { cleanup: "manual" });
  const storage = new AgentStorage(`${cwd}/agents`, createTestLogger());
  const client = createTestAgentClient("codex");
  const createSession = client.createSession.bind(client);
  let accepted = 0;
  client.createSession = async (config, launchContext, options) => {
    const session = await createSession(config, launchContext, options);
    session.tryHandleOutOfBand = (prompt) => {
      if (prompt !== "/pause") return null;
      return {
        async run({ emit }) {
          emit({
            type: "timeline",
            provider: "codex",
            item: { type: "assistant_message", text: "pause accepted" },
          });
        },
      };
    };
    return session;
  };
  const manager = new AgentManager({
    clients: { codex: client },
    registry: storage,
    logger: createTestLogger(),
  });
  const agent = await manager.createAgent({ provider: "codex", cwd }, undefined, {
    workspaceId: "workspace-wave210",
  });

  try {
    await expect(
      manager.tryRunOutOfBand(agent.id, "/pause", { clientMessageId: "pause-message" }, () => {
        accepted += 1;
        return true;
      }),
    ).resolves.toBe(true);
    await manager.flush();

    expect(accepted).toBe(1);
    expect(manager.hasInFlightRun(agent.id)).toBe(false);
    expect(await manager.getTimeline(agent.id)).toContainEqual({
      type: "assistant_message",
      text: "pause accepted",
    });
    await expect(manager.tryRunOutOfBand(agent.id, "ordinary prompt")).resolves.toBe(false);
  } finally {
    await manager.closeAgent(agent.id);
    await manager.flush();
    await storage.flush();
    await removeTempDir(cwd);
  }
});
