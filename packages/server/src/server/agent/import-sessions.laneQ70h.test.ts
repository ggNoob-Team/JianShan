import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { afterEach, expect, test } from "vitest";
import path from "node:path";

import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";
import { importProviderSession } from "./import-sessions.js";
import {
  createPersistedWorkspaceRecord,
  type PersistedWorkspaceRecord,
} from "../workspace-registry.js";
import type {
  ImportWorkspaceInput,
  ImportWorkspaceResult,
  WorkspaceProvisioningService,
} from "../session/workspace-provisioning/workspace-provisioning-service.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeTempDir(root)));
});

test("imports a provider session through the real manager and preserves imported timeline rows", async () => {
  const cwd = await createTempDir("paseo-import-laneq70h-");
  roots.push(cwd);
  const storage = new AgentStorage(path.join(cwd, "agents"), createTestLogger());
  const client = createTestAgentClient("codex");
  client.importSession = async (input, context) => {
    const imported = await client.createSession(context.config);
    return {
      session: imported,
      config: context.config,
      persistence: { provider: "codex", sessionId: input.providerHandleId },
      timeline: [
        { item: { type: "user_message", text: "imported prompt" } },
        { item: { type: "assistant_message", text: "imported answer" } },
      ],
    };
  };
  const manager = new AgentManager({
    clients: { codex: client },
    registry: storage,
    logger: createTestLogger(),
  });
  const workspaceProvisioning = {
    async runInImportWorkspace<T>(
      input: ImportWorkspaceInput,
      operation: (workspace: PersistedWorkspaceRecord) => Promise<T>,
    ): Promise<ImportWorkspaceResult<T>> {
      const workspace = createPersistedWorkspaceRecord({
        workspaceId: input.requestedWorkspaceId ?? "workspace-import-laneq70h",
        projectId: "project-import-laneq70h",
        cwd: input.cwd,
        kind: "directory",
        displayName: "Imported",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      });
      return { value: await operation(workspace), createdWorkspace: null };
    },
  } satisfies Pick<WorkspaceProvisioningService, "runInImportWorkspace">;

  try {
    const result = await importProviderSession({
      request: {
        requestId: "import-laneq70h",
        provider: "codex",
        providerHandleId: "thread-laneq70h",
        cwd,
        workspaceId: "workspace-import-laneq70h",
        labels: { imported: "true" },
      },
      workspaceProvisioning,
      agentManager: manager,
      agentStorage: storage,
      logger: createTestLogger(),
    });

    expect({
      provider: result.snapshot.provider,
      workspaceId: result.snapshot.workspaceId,
      labels: result.snapshot.labels,
      timelineSize: result.timelineSize,
      timeline: await manager.getTimeline(result.snapshot.id),
    }).toEqual({
      provider: "codex",
      workspaceId: "workspace-import-laneq70h",
      labels: { imported: "true" },
      timelineSize: 2,
      timeline: [
        { type: "user_message", text: "imported prompt" },
        { type: "assistant_message", text: "imported answer" },
      ],
    });
  } finally {
    await manager.closeAgent(manager.listAgents()[0]?.id ?? "").catch(() => undefined);
    await manager.flush().catch(() => undefined);
    await storage.flush().catch(() => undefined);
  }
});
