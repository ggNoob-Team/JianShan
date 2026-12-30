import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { afterEach, describe, expect, test } from "vitest";

import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { AgentManager } from "./agent-manager.js";
import type { AgentClient } from "./agent-sdk-types.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeTempDir(root)));
});

async function createRoot(): Promise<string> {
  const root = await createTempDir("paseo-manager-laneq70g-");
  roots.push(root);
  return root;
}

describe("AgentManager cleanup and provider error lane", () => {
  test("closes the temporary draft-command session after listing commands", async () => {
    const cwd = await createRoot();
    let closeCount = 0;
    const client = createTestAgentClient("codex");
    const createSession = client.createSession.bind(client);
    client.createSession = async (config, launchContext, options) => {
      const session = await createSession(config, launchContext, options);
      const close = session.close.bind(session);
      session.listCommands = async () => [
        { name: "draft", description: "Offline draft", argumentHint: "" },
      ];
      session.close = async () => {
        closeCount += 1;
        await close();
      };
      return session;
    };
    const manager = new AgentManager({
      clients: { codex: client },
      logger: createTestLogger(),
    });

    try {
      await expect(
        manager.listDraftCommands({ provider: "codex", cwd, model: "gpt-5.4" }),
      ).resolves.toEqual([{ name: "draft", description: "Offline draft", argumentHint: "" }]);
      expect(closeCount).toBe(1);
      expect(manager.listAgents()).toEqual([]);
    } finally {
      await manager.flush().catch(() => undefined);
    }
  });

  test("returns a structured availability error when a client probe fails", async () => {
    const base = createTestAgentClient("codex");
    const failingClient: AgentClient = {
      ...base,
      async isAvailable() {
        throw new Error("offline probe failed");
      },
    };
    const manager = new AgentManager({
      clients: { codex: failingClient },
      logger: createTestLogger(),
    });

    await expect(manager.getProviderAvailability("codex")).resolves.toEqual({
      provider: "codex",
      available: false,
      error: "offline probe failed",
    });
    expect(manager.listAgents()).toEqual([]);
    await manager.flush();
  });
});
