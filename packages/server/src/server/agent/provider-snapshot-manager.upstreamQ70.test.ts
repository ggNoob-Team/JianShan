import { expect, test } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import type { AgentCapabilityFlags, AgentClient, AgentModelDefinition } from "./agent-sdk-types.js";
import { ProviderSnapshotManager } from "./provider-snapshot-manager.js";

const capabilities: AgentCapabilityFlags = {
  supportsStreaming: false,
  supportsSessionPersistence: false,
  supportsDynamicModes: false,
  supportsMcpServers: false,
  supportsReasoningStream: false,
  supportsToolInvocations: false,
  supportsRewindConversation: false,
  supportsRewindFiles: false,
  supportsRewindBoth: false,
};

function createManager(state: {
  models: AgentModelDefinition[];
  failures: number;
  fetches: number;
  shutdowns: number;
}): ProviderSnapshotManager {
  const client: AgentClient = {
    provider: "codex",
    capabilities,
    async createSession() {
      throw new Error("not used");
    },
    async resumeSession() {
      throw new Error("not used");
    },
    async isAvailable() {
      return true;
    },
    async fetchCatalog() {
      state.fetches += 1;
      if (state.failures > 0) {
        state.failures -= 1;
        throw new Error("catalog temporarily unavailable");
      }
      return { models: state.models, modes: [{ id: "default", label: "Default" }] };
    },
    async shutdown() {
      state.shutdowns += 1;
    },
  };
  return new ProviderSnapshotManager({
    logger: createTestLogger(),
    extraClients: { codex: client },
    providerOverrides: {
      claude: { enabled: false },
      copilot: { enabled: false },
      opencode: { enabled: false },
      pi: { enabled: false },
    },
  });
}

function model(id: string): AgentModelDefinition {
  return { provider: "codex", id, label: id, isDefault: true };
}

test("deduplicates concurrent cold catalogue reads and publishes one settled transition", async () => {
  const state = { models: [model("first")], failures: 0, fetches: 0, shutdowns: 0 };
  const manager = createManager(state);
  const transitions: Array<{ previous: string; current: string }> = [];
  manager.on("change", ({ previous, current }) => {
    const previousEntry = previous.records.find(
      (record) => record.entry.provider === "codex",
    )?.entry;
    const currentEntry = current.records.find((record) => record.entry.provider === "codex")?.entry;
    transitions.push({
      previous: previousEntry?.status ?? "missing",
      current: currentEntry?.status ?? "missing",
    });
  });

  try {
    const entries = await Promise.all(
      Array.from({ length: 4 }, () => manager.getProvider({ provider: "codex", wait: true })),
    );
    expect(entries.map((entry) => entry.models?.[0]?.id)).toEqual([
      "first",
      "first",
      "first",
      "first",
    ]);
    expect(state.fetches).toBe(1);
    expect(transitions).toEqual([{ previous: "loading", current: "ready" }]);
  } finally {
    await manager.shutdown();
    manager.destroy();
  }
});

test("publishes a failed refresh then recovers with the new model catalogue", async () => {
  const state = { models: [model("first")], failures: 0, fetches: 0, shutdowns: 0 };
  const manager = createManager(state);
  try {
    await manager.getProvider({
      provider: "codex",
      cwd: "/tmp/provider-snapshot-upstream",
      wait: true,
    });
    state.models = [model("recovered")];
    state.failures = 1;
    await manager.refreshSnapshotForCwd({
      cwd: "/tmp/provider-snapshot-upstream",
      providers: ["codex"],
    });
    const failed = await manager.getProvider({
      provider: "codex",
      cwd: "/tmp/provider-snapshot-upstream",
    });
    expect({ provider: failed.provider, status: failed.status, error: failed.error }).toEqual({
      provider: "codex",
      status: "error",
      error: "catalog temporarily unavailable",
    });

    await manager.refreshSnapshotForCwd({
      cwd: "/tmp/provider-snapshot-upstream",
      providers: ["codex"],
    });
    const recovered = await manager.getProvider({
      provider: "codex",
      cwd: "/tmp/provider-snapshot-upstream",
      wait: true,
    });
    expect({
      provider: recovered.provider,
      status: recovered.status,
      models: recovered.models,
    }).toEqual({
      provider: "codex",
      status: "ready",
      models: [{ provider: "codex", id: "recovered", label: "recovered", isDefault: true }],
    });
    expect(state.fetches).toBe(3);
  } finally {
    await manager.shutdown();
    manager.destroy();
  }
});

test("does not duplicate notifications when an unchanged catalogue is refreshed", async () => {
  const state = { models: [model("stable")], failures: 0, fetches: 0, shutdowns: 0 };
  const manager = createManager(state);
  let changes = 0;
  manager.on("change", () => {
    changes += 1;
  });
  try {
    await manager.getProvider({ provider: "codex", wait: true });
    const before = changes;
    await manager.refreshSnapshotForCwd({
      cwd: "/tmp/provider-snapshot-stable",
      providers: ["codex"],
    });
    await manager.refreshSnapshotForCwd({
      cwd: "/tmp/provider-snapshot-stable",
      providers: ["codex"],
    });
    expect(changes - before).toBe(1);
    expect(state.fetches).toBe(3);
  } finally {
    await manager.shutdown();
    manager.destroy();
  }
});

test("shuts down the materialized client and ignores refreshes after destroy", async () => {
  const state = { models: [model("dispose")], failures: 0, fetches: 0, shutdowns: 0 };
  const manager = createManager(state);
  await manager.getProvider({ provider: "codex", wait: true });
  manager.destroy();
  await manager.shutdown();
  expect(state.shutdowns).toBe(1);
  expect(state.fetches).toBe(1);
});
