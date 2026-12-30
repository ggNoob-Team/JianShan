import { createTempDirSync, removeTempDirSync } from "../../test-utils/temp-dir.js";
import { afterEach, describe, expect, test } from "vitest";

import { AgentSnapshotPayloadSchema, type AgentSnapshotPayload } from "../messages.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { AgentManager } from "./agent-manager.js";
import { AgentDirectory } from "./directory.js";
import { AgentStorage, type StoredAgentRecord } from "./agent-storage.js";
import type { PersistedWorkspaceRecord } from "../workspace-registry.js";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    removeTempDirSync(directory);
  }
});

function storedRecord(overrides: Partial<StoredAgentRecord> = {}): StoredAgentRecord {
  return {
    id: "agent-stored",
    provider: "codex",
    cwd: "/workspace/project",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-02T00:00:00.000Z",
    labels: {},
    metadata: {},
    lastStatus: "idle",
    config: null,
    ...overrides,
  };
}

function workspaceRecord(workspaceId: string, background: boolean): PersistedWorkspaceRecord {
  return {
    workspaceId,
    projectId: "project-manager70",
    cwd: "/workspace/project",
    kind: "directory",
    displayName: workspaceId,
    title: null,

    branch: null,
    worktreeRoot: null,
    baseBranch: null,
    isPaseoOwnedWorktree: false,
    isPaseoOwnedDirectory: false,
    mainRepoRoot: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-02T00:00:00.000Z",
    archivedAt: null,
    autoArchivedChangeRequestUrl: null,
    pinnedAt: null,
    metadata: {},
    background,
  };
}

function snapshot(record: StoredAgentRecord): AgentSnapshotPayload {
  return AgentSnapshotPayloadSchema.parse({
    id: record.id,
    provider: record.provider,
    cwd: record.cwd,
    workspaceId: record.workspaceId,
    model: record.config?.model ?? null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    lastUserMessageAt: record.lastUserMessageAt ?? null,
    status: record.lastStatus,
    capabilities: {
      supportsStreaming: false,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: false,
    },
    currentModeId: record.lastModeId ?? null,
    availableModes: [],
    pendingPermissions: [],
    persistence: record.persistence ?? null,
    title: record.title ?? null,
    labels: record.labels,
    archivedAt: record.archivedAt ?? null,
    internal: record.internal,
  });
}

async function createDirectory(options: {
  records: StoredAgentRecord[];
  backgroundWorkspaceIds?: string[];
  visibleProviders?: string[];
  availableProviders?: string[];
}): Promise<AgentDirectory> {
  const manager = new AgentManager({ logger: createTestLogger() });
  const storageDirectory = createTempDirSync("agent-directory-manager70-", { cleanup: "manual" });
  temporaryDirectories.push(storageDirectory);
  const storage = new AgentStorage(storageDirectory, createTestLogger());
  for (const record of options.records) {
    await storage.upsert(record);
  }
  const backgroundIds = new Set(options.backgroundWorkspaceIds ?? []);
  const visibleProviders = new Set(options.visibleProviders ?? ["codex"]);
  const availableProviders = new Set(options.availableProviders ?? ["codex"]);
  return new AgentDirectory({
    manager,
    storage: {
      listActive: async (filter) => await storage.listActive(filter),
      listByWorkspaces: async () => await storage.listByWorkspaces(new Set()),
      lastUserMessageAtByWorkspace: async () => new Map(),
      get: async (id: string) => await storage.get(id),
    },
    workspaces: {
      get: async (workspaceId: string) =>
        backgroundIds.has(workspaceId) ? workspaceRecord(workspaceId, true) : null,
    },
    projectLive: async (agent) => {
      void agent;
      throw new Error("live projection should not run in this fixture");
    },
    projectStored: snapshot,
    isProviderVisible: (provider) => visibleProviders.has(provider),
    isStoredProviderAvailable: (record) => availableProviders.has(record.provider),
  });
}

describe("agent directory filtering", () => {
  test("excludes internal, archived, background, labeled, unavailable, and hidden records by policy", async () => {
    const directory = await createDirectory({
      backgroundWorkspaceIds: ["workspace-background"],
      visibleProviders: ["codex"],
      availableProviders: ["codex"],
      records: [
        storedRecord({ id: "visible", labels: { team: "core" } }),
        storedRecord({ id: "background", workspaceId: "workspace-background" }),
        storedRecord({ id: "internal", internal: true }),
        storedRecord({ id: "archived", archivedAt: "2026-12-03T00:00:00.000Z" }),
        storedRecord({ id: "hidden-provider", provider: "claude" }),
        storedRecord({ id: "unavailable", provider: "codex" }),
      ],
    });

    const records = await directory.list({ labels: { team: "core" } });

    expect(records.map((record) => record.id)).toEqual(["visible"]);
  });

  test("can opt into archived, background, and unavailable persisted records", async () => {
    const directory = await createDirectory({
      backgroundWorkspaceIds: ["workspace-background"],
      availableProviders: [],
      records: [
        storedRecord({ id: "background", workspaceId: "workspace-background" }),
        storedRecord({ id: "archived", archivedAt: "2026-12-03T00:00:00.000Z" }),
        storedRecord({ id: "unavailable", provider: "codex" }),
      ],
    });

    const records = await directory.list({
      includeArchived: true,
      includeBackground: true,
      includeUnavailablePersisted: true,
    });

    expect(records.map((record) => record.id).sort()).toEqual([
      "archived",
      "background",
      "unavailable",
    ]);
  });

  test("includes exact-id snapshots regardless of workspace background status", async () => {
    const directory = await createDirectory({
      backgroundWorkspaceIds: ["workspace-background"],
      records: [storedRecord({ id: "background", workspaceId: "workspace-background" })],
    });
    const background = snapshot(
      storedRecord({ id: "background", workspaceId: "workspace-background" }),
    );

    await expect(directory.includes(background)).resolves.toBe(false);
    await expect(directory.includes(background, true)).resolves.toBe(true);
    await expect(directory.includes({ ...background, internal: true }, true)).resolves.toBe(false);
  });
});
