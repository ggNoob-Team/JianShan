import { describe, expect, test } from "vitest";

import { createTestLogger } from "../../test-utils/test-logger.js";
import type {
  AgentCapabilityFlags,
  AgentClient,
  AgentModelDefinition,
  AgentProvider,
  FetchCatalogOptions,
  ProviderCatalog,
  ProviderRefreshContext,
} from "./agent-sdk-types.js";
import { ProviderSnapshotManager } from "./provider-snapshot-manager.js";
import type { ProviderOverride } from "./provider-launch-config.js";

const CAPABILITIES: AgentCapabilityFlags = {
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

function model(provider: AgentProvider, id: string, label = id): AgentModelDefinition {
  return { provider, id, label, isDefault: true };
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
} {
  let resolvePromise!: (value: T) => void;
  let rejectPromise!: (error: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

function waitForAbort(signal: AbortSignal, state: { aborted: boolean }): Promise<never> {
  return new Promise<never>((_resolve, reject) => {
    const onAbort = () => {
      state.aborted = true;
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function createClient(
  provider: AgentProvider,
  fetchCatalog: (
    options: FetchCatalogOptions,
    context?: ProviderRefreshContext,
  ) => Promise<ProviderCatalog>,
  onShutdown?: () => void,
): AgentClient {
  return {
    provider,
    capabilities: CAPABILITIES,
    async createSession() {
      throw new Error("session creation is not part of this snapshot fixture");
    },
    async resumeSession() {
      throw new Error("session resume is not part of this snapshot fixture");
    },
    async isAvailable() {
      return true;
    },
    fetchCatalog,
    async shutdown() {
      onShutdown?.();
    },
  } satisfies AgentClient;
}

function createManager(
  clients: Partial<Record<AgentProvider, AgentClient>>,
): ProviderSnapshotManager {
  const providerOverrides: Record<string, ProviderOverride> = {
    copilot: { enabled: false },
    opencode: { enabled: false },
    pi: { enabled: false },
  };
  if (!clients.claude) providerOverrides.claude = { enabled: false };
  return new ProviderSnapshotManager({
    logger: createTestLogger(),
    providerOverrides,
    extraClients: clients,
  });
}

describe("ProviderSnapshotManager upstream AQ70", () => {
  test("does not let an older client refresh overwrite a newer refresh result", async () => {
    let fetches = 0;
    let firstRefreshStarted!: () => void;
    let secondRefreshStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      firstRefreshStarted = resolve;
    });
    const secondStarted = new Promise<void>((resolve) => {
      secondRefreshStarted = resolve;
    });
    const pending: Array<ReturnType<typeof deferred<ProviderCatalog>>> = [];
    const client = createClient("codex", async () => {
      fetches += 1;
      if (fetches === 1) return { models: [model("codex", "initial")], modes: [] };
      const current = deferred<ProviderCatalog>();
      pending.push(current);
      if (fetches === 2) firstRefreshStarted();
      if (fetches === 3) secondRefreshStarted();
      return current.promise;
    });
    const manager = createManager({ codex: client });

    try {
      await manager.getProvider({ provider: "codex", cwd: "/offline/race", wait: true });
      const olderRefresh = manager.refreshSnapshotForCwd({
        cwd: "/offline/race",
        providers: ["codex"],
      });
      await firstStarted;
      const newerRefresh = manager.refreshSnapshotForCwd({
        cwd: "/offline/race",
        providers: ["codex"],
      });
      await secondStarted;

      pending[1]!.resolve({ models: [model("codex", "newer")], modes: [] });
      pending[0]!.resolve({ models: [model("codex", "older")], modes: [] });
      await Promise.all([olderRefresh, newerRefresh]);

      await expect(
        manager.getProvider({ provider: "codex", cwd: "/offline/race", wait: true }),
      ).resolves.toMatchObject({ status: "ready", models: [{ id: "newer" }] });
      expect(fetches).toBe(3);
    } finally {
      await manager.shutdown();
      manager.destroy();
    }
  });

  test("changes one provider's local configuration without refetching an unaffected provider", async () => {
    const fetches = { codex: 0, claude: 0 };
    const codex = createClient("codex", async () => {
      fetches.codex += 1;
      return { models: [model("codex", "codex-model")], modes: [] };
    });
    const claude = createClient("claude", async () => {
      fetches.claude += 1;
      return { models: [model("claude", "claude-model")], modes: [] };
    });
    const manager = createManager({ codex, claude });

    try {
      await manager.getProvider({ provider: "codex", wait: true });
      await manager.getProvider({ provider: "claude", wait: true });
      manager.applyMutableProviderConfig({ codex: { label: "Local Codex" } });

      await expect(manager.getProvider({ provider: "codex", wait: true })).resolves.toMatchObject({
        provider: "codex",
        label: "Local Codex",
        models: [{ id: "codex-model" }],
      });
      await expect(manager.getProvider({ provider: "claude", wait: true })).resolves.toMatchObject({
        provider: "claude",
        models: [{ id: "claude-model" }],
      });
      expect(fetches).toEqual({ codex: 2, claude: 1 });
    } finally {
      await manager.shutdown();
      manager.destroy();
    }
  });

  test("aborts an unfinished refresh during shutdown and still releases the client", async () => {
    let fetches = 0;
    let refreshStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      refreshStarted = resolve;
    });
    const abortState = { aborted: false };
    let shutdowns = 0;
    const client = createClient(
      "codex",
      async (_options, context) => {
        fetches += 1;
        if (fetches === 1) return { models: [model("codex", "initial")], modes: [] };
        refreshStarted();
        const signal = context?.signal;
        if (!signal) throw new Error("refresh context signal is required");
        await waitForAbort(signal, abortState);
        throw new Error("aborted refresh did not stop");
      },
      () => {
        shutdowns += 1;
      },
    );
    const manager = createManager({ codex: client });

    await manager.getProvider({ provider: "codex", cwd: "/offline/dispose", wait: true });
    const refresh = manager.refreshSnapshotForCwd({
      cwd: "/offline/dispose",
      providers: ["codex"],
    });
    await started;
    await manager.shutdown();
    await refresh;
    manager.destroy();

    expect(fetches).toBe(2);
    expect(abortState.aborted).toBe(true);
    expect(shutdowns).toBe(1);
  });

  test("retries a failed workspace catalogue read on the next waiting client read", async () => {
    let fetches = 0;
    const client = createClient("codex", async () => {
      fetches += 1;
      if (fetches === 1) throw new Error("temporary catalogue failure");
      return { models: [model("codex", "recovered")], modes: [] };
    });
    const manager = createManager({ codex: client });

    try {
      await expect(
        manager.getProvider({ provider: "codex", cwd: "/offline/retry", wait: true }),
      ).resolves.toMatchObject({ status: "error", error: "temporary catalogue failure" });
      await expect(
        manager.getProvider({ provider: "codex", cwd: "/offline/retry", wait: true }),
      ).resolves.toMatchObject({ status: "ready", models: [{ id: "recovered" }] });
      expect(fetches).toBe(2);
    } finally {
      await manager.shutdown();
      manager.destroy();
    }
  });
});
