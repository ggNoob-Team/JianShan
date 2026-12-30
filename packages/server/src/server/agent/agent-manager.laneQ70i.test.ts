import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { afterEach, expect, test } from "vitest";

import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { AgentManager } from "./agent-manager.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeTempDir(root)));
});

test("retires a live provider runtime, closes it, and admits the replacement client", async () => {
  const cwd = await createTempDir("paseo-manager-laneq70i-retire-");
  roots.push(cwd);
  let closeCount = 0;
  const originalClient = createTestAgentClient("codex", {
    closeSession: async () => {
      closeCount += 1;
    },
  });
  const replacementClient = createTestAgentClient("codex");
  const manager = new AgentManager({
    clients: { codex: originalClient },
    logger: createTestLogger(),
  });
  const first = await manager.createAgent({ provider: "codex", cwd }, undefined, {
    workspaceId: undefined,
  });

  try {
    manager.updateProviderRegistry({
      providerDefinitions: { codex: { enabled: true } },
      clients: { codex: replacementClient },
      retiredProviders: ["codex"],
    });
    await manager.closeAgent(first.id);
    await manager.flush();

    expect({ closed: closeCount, liveAgent: manager.getAgent(first.id) }).toEqual({
      closed: 1,
      liveAgent: null,
    });

    const second = await manager.createAgent({ provider: "codex", cwd }, undefined, {
      workspaceId: undefined,
    });
    expect({ provider: second.provider, lifecycle: second.lifecycle }).toEqual({
      provider: "codex",
      lifecycle: "idle",
    });
    await manager.closeAgent(second.id);
  } finally {
    await manager.closeAgent(first.id).catch(() => undefined);
    await manager.flush().catch(() => undefined);
  }
});
