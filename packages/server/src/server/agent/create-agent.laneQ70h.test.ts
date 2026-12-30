import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { afterEach, expect, test } from "vitest";
import path from "node:path";

import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";
import type { ProviderSnapshotManager } from "./provider-snapshot-manager.js";
import { createAgentCommand } from "./create-agent/create.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeTempDir(root)));
});

async function createRoot(): Promise<string> {
  const root = await createTempDir("paseo-create-laneq70h-");
  roots.push(root);
  return root;
}

test("createAgentCommand uses a real manager for initial prompt startup and preserves the live snapshot", async () => {
  const cwd = await createRoot();
  const storage = new AgentStorage(path.join(cwd, "agents"), createTestLogger());
  const manager = new AgentManager({
    clients: createTestAgentClients(),
    registry: storage,
    logger: createTestLogger(),
  });
  let readyId: string | null = null;

  try {
    const providerSnapshotManager = {
      async resolveCreateConfig() {
        return { modeId: undefined, providerOptions: undefined };
      },
    } satisfies Pick<ProviderSnapshotManager, "resolveCreateConfig">;
    const result = await createAgentCommand(
      {
        agentManager: manager,
        agentStorage: storage,
        logger: createTestLogger(),
        providerSnapshotManager,
      },
      {
        kind: "session",
        config: { provider: "codex" as const, cwd },
        workspaceId: "workspace-laneq70h",
        background: false,
        initialPrompt: "respond with exactly: created",
        clientMessageId: "create-message-laneq70h",
        labels: { lane: "Q" },
        provisionalTitle: "Created agent",
        firstAgentContext: { attachments: [] },
        onAgentReady: async (agent) => {
          readyId = agent.id;
        },
      },
    );
    readyId = readyId ?? result.snapshot.id;
    await manager.waitForAgentEvent(result.snapshot.id);

    expect({
      readyId,
      snapshotId: result.snapshot.id,
      started: result.initialPromptStarted,
      promptError: result.initialPromptError,
      lifecycle: manager.getAgent(result.snapshot.id)?.lifecycle,
      title: manager.getAgent(result.snapshot.id)?.config.title,
      workspaceId: manager.getAgent(result.snapshot.id)?.workspaceId,
      labels: manager.getAgent(result.snapshot.id)?.labels,
    }).toEqual({
      readyId: result.snapshot.id,
      snapshotId: result.snapshot.id,
      started: true,
      promptError: null,
      lifecycle: "idle",
      title: undefined,
      workspaceId: "workspace-laneq70h",
      labels: { lane: "Q" },
    });
    expect(await manager.getTimeline(result.snapshot.id)).toContainEqual({
      type: "assistant_message",
      text: "created",
    });
  } finally {
    if (readyId) await manager.closeAgent(readyId).catch(() => undefined);
    await manager.flush().catch(() => undefined);
    await storage.flush().catch(() => undefined);
  }
});
