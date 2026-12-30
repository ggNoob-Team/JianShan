import { expect, test } from "vitest";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";

test("reloading a settled agent replaces its runtime and preserves the ordered owned history", async () => {
  const cwd = await createTempDir("agent-manager-upstream-q70-", { cleanup: "manual" });
  const storage = new AgentStorage(`${cwd}/agents`, createTestLogger());
  let closeCount = 0;
  let resumeCount = 0;
  const client = createTestAgentClient("codex", {
    closeSession: async () => {
      closeCount += 1;
    },
  });
  const resumeSession = client.resumeSession.bind(client);
  client.resumeSession = async (...args) => {
    resumeCount += 1;
    return resumeSession(...args);
  };
  const manager = new AgentManager({
    clients: { codex: client },
    registry: storage,
    logger: createTestLogger(),
  });
  const agent = await manager.createAgent({ provider: "codex", cwd }, undefined, {
    workspaceId: "workspace-upstream-q70",
    labels: { lane: "upstream" },
  });

  try {
    await manager.runAgent(agent.id, "respond with exactly: before reload");
    const before = await manager.getTimeline(agent.id);
    expect(before.filter((item) => item.type === "assistant_message")).toEqual([
      { type: "assistant_message", text: "before reload" },
    ]);

    const reloaded = await manager.reloadAgentSession(agent.id);
    const after = await manager.getTimeline(agent.id);
    expect({
      id: reloaded.id,
      lifecycle: reloaded.lifecycle,
      labels: reloaded.labels,
      workspaceId: reloaded.workspaceId,
      assistantHistory: after.filter((item) => item.type === "assistant_message"),
      resumeCount,
      closeCount,
    }).toEqual({
      id: agent.id,
      lifecycle: "idle",
      labels: { lane: "upstream" },
      workspaceId: "workspace-upstream-q70",
      assistantHistory: [{ type: "assistant_message", text: "before reload" }],
      resumeCount: 1,
      closeCount: 1,
    });

    const secondRun = await manager.runAgent(agent.id, "respond with exactly: after reload");
    expect(secondRun.finalText).toBe("after reload");
    expect(
      (await manager.getTimeline(agent.id)).filter((item) => item.type === "assistant_message"),
    ).toEqual([{ type: "assistant_message", text: "before reloadafter reload" }]);
  } finally {
    await manager.closeAgent(agent.id);
    await manager.flush();
    await storage.flush();
    await removeTempDir(cwd);
  }
});

test("a failed provider availability probe is reported without creating or retaining a runtime", async () => {
  const manager = new AgentManager({
    clients: {
      codex: {
        ...createTestAgentClient("codex"),
        isAvailable: async () => {
          throw new Error("offline provider probe");
        },
      },
    },
    logger: createTestLogger(),
  });

  await expect(manager.getProviderAvailability("codex")).resolves.toEqual({
    provider: "codex",
    available: false,
    error: "offline provider probe",
  });
  expect(manager.listAgents()).toEqual([]);
  await manager.flush();
});
