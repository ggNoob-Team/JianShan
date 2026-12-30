import path from "node:path";
import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import { expect, test } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { HostDirectory } from "@getpaseo/protocol/hosts";

import { createTestLogger } from "../../../test-utils/test-logger.js";
import { createTestProjectConfigStore } from "../../../test-utils/project-config-store.js";
import { AgentManager } from "../agent-manager.js";
import { AgentStorage } from "../agent-storage.js";
import { ProviderSnapshotManager } from "../provider-snapshot-manager.js";
import { createPaseoAgentToolManifest, createPaseoToolCatalog } from "./paseo-tools.js";
import type { PaseoToolHostDependencies } from "./paseo-tools.js";
import type { ToolHosts } from "../host-operations/index.js";

const hostDirectory: HostDirectory = {
  self: { serverId: "srv-local", label: "Local" },
  hosts: [],
};

function createHosts(): ToolHosts {
  return {
    directory: async () => hostDirectory,
    use<T>(_serverId: string, _action: (client: DaemonClient) => Promise<T>): Promise<T> {
      throw new Error("Unexpected remote host route");
    },
  };
}

async function withCatalog(
  policy: PaseoToolHostDependencies["paseoToolPolicy"],
  run: (
    catalog: ReturnType<typeof createPaseoToolCatalog>,
    manifest: ReturnType<typeof createPaseoAgentToolManifest>,
  ) => Promise<void>,
): Promise<void> {
  const root = await createTempDir("paseo-tools-lane-a70g-");
  const logger = createTestLogger();
  const agentManager = new AgentManager({ logger });
  const agentStorage = new AgentStorage(path.join(root, "agents"), logger);
  const providerSnapshotManager = new ProviderSnapshotManager({ logger });
  const workspaceRegistry = {
    get: async (_workspaceId: string) => null,
    listActive: async () => [],
    update: async () => null,
    upsert: async () => undefined,
  };
  const options: PaseoToolHostDependencies = {
    projectConfigStore: createTestProjectConfigStore(),
    agentManager,
    agentStorage,
    providerSnapshotManager,
    workspaceRegistry,
    hosts: createHosts,
    serverId: "srv-local",
    paseoToolPolicy: policy,
    logger,
  };

  try {
    await run(createPaseoToolCatalog(options), createPaseoAgentToolManifest(options));
  } finally {
    await providerSnapshotManager.shutdown();
    await removeTempDir(root);
  }
}

test("Paseo tool policy removes disabled host tools from both catalog scopes", async () => {
  await withCatalog(
    { enabled: true, disabledTools: ["list_agents", "list_hosts"] },
    async (catalog, manifest) => {
      expect(catalog.tools.has("list_agents")).toBe(false);
      expect(catalog.tools.has("list_hosts")).toBe(false);
      expect(catalog.tools.has("device_info")).toBe(false);
      expect(manifest.tools.has("list_agents")).toBe(false);
      expect(manifest.tools.has("list_hosts")).toBe(false);
      expect(manifest.tools.has("device_exec")).toBe(false);

      await expect(catalog.executeTool("list_agents", {})).rejects.toThrow(
        "Paseo tool not found: list_agents",
      );
      await expect(catalog.executeTool("list_hosts", {})).rejects.toThrow(
        "Paseo tool not found: list_hosts",
      );
    },
  );
});

test("Paseo tool policy preserves unrelated tools while disabling the entire device family", async () => {
  await withCatalog({ enabled: true, disabledTools: ["list_hosts"] }, async (catalog, manifest) => {
    expect(catalog.tools.has("list_profiles")).toBe(true);
    expect(catalog.tools.has("list_pending_permissions")).toBe(true);
    expect(catalog.tools.has("list_hosts")).toBe(false);
    expect(catalog.tools.has("device_exec")).toBe(false);
    expect(manifest.tools.has("list_profiles")).toBe(true);
    expect(manifest.tools.has("list_pending_permissions")).toBe(true);
    expect(manifest.tools.has("list_hosts")).toBe(false);

    await expect(catalog.executeTool("list_profiles", {})).resolves.toEqual({
      content: [],
      structuredContent: { profiles: [] },
    });
    await expect(catalog.executeTool("list_pending_permissions", {})).resolves.toEqual({
      content: [],
      structuredContent: { permissions: [] },
    });
  });
});
