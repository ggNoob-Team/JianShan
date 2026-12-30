import path from "node:path";
import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import { describe, expect, test } from "vitest";

import { AgentManager } from "../agent-manager.js";
import { AgentStorage } from "../agent-storage.js";
import { ProviderSnapshotManager } from "../provider-snapshot-manager.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { createPaseoToolCatalog } from "./paseo-tools.js";
import { createTestProjectConfigStore } from "../../../test-utils/project-config-store.js";

describe("Paseo tool argument validation", () => {
  test("rejects invalid tool arguments before invoking a handler", async () => {
    const paseoHome = await createTempDir("paseo-tool-validation-");
    const logger = createTestLogger();
    const agentManager = new AgentManager({ logger });
    const agentStorage = new AgentStorage(path.join(paseoHome, "agents"), logger);
    const providerSnapshotManager = new ProviderSnapshotManager({ logger });
    const catalog = createPaseoToolCatalog({
      projectConfigStore: createTestProjectConfigStore(),
      agentManager,
      agentStorage,
      providerSnapshotManager,
      logger,
    });

    try {
      await expect(
        catalog.executeTool("create_agent", {
          title: "Child",
          provider: "codex/gpt-5.4",
          unexpected: true,
        }),
      ).rejects.toThrow(/initialPrompt|prompt is required|invalid/i);
      await expect(
        catalog.executeTool("create_schedule", {
          prompt: "Run later",
          provider: "codex/gpt-5.4",
          cron: "0 0 * * *",
          expiresIn: "not-a-duration",
        }),
      ).rejects.toThrow(/expiresIn|duration/i);
    } finally {
      await providerSnapshotManager.shutdown();
      await removeTempDir(paseoHome);
    }
  });

  test("validates agent listing bounds before invoking the catalog handler", async () => {
    const paseoHome = await createTempDir("paseo-agent-list-validation-");
    const logger = createTestLogger();
    const agentManager = new AgentManager({ logger });
    const agentStorage = new AgentStorage(path.join(paseoHome, "agents"), logger);
    const providerSnapshotManager = new ProviderSnapshotManager({ logger });
    const catalog = createPaseoToolCatalog({
      projectConfigStore: createTestProjectConfigStore(),
      agentManager,
      agentStorage,
      providerSnapshotManager,
      logger,
      workspaceRegistry: {
        get: async () => null,
        listActive: async () => [],
        update: async () => null,
        upsert: async () => undefined,
      },
    });

    try {
      await expect(catalog.executeTool("list_agents", { limit: 201 })).rejects.toThrow(
        /too big|less than or equal to|invalid/i,
      );
    } finally {
      await providerSnapshotManager.shutdown();
      await removeTempDir(paseoHome);
    }
  });
});
