import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultHostAppearance } from "@/hosts/appearance";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import type { Agent } from "@/stores/session-store";
import type { HostConnection, HostProfile } from "@/types/host-connection";
import { ReplicaCache } from "./replica-cache";
import type { ReplicaRow, ReplicaRowStore } from "./replica-cache/row-store";
import {
  HostRuntimeStore,
  readInitialDaemonConnectionHint,
  type HostRuntimeControllerDeps,
  type HostRuntimeStorage,
} from "./host-runtime";

const registryKey = "@paseo:daemon-registry";
const e2eKey = "@paseo:e2e";
const hintKey = "__PASEO_INITIAL_DAEMON_CONNECTION__";

function createStorage(entries: Record<string, string> = {}): HostRuntimeStorage & {
  values: Map<string, string>;
} {
  const values = new Map(Object.entries(entries));
  return {
    values,
    getItem: async (key) => values.get(key) ?? null,
    setItem: async (key, value) => {
      values.set(key, value);
    },
    removeItem: async (key) => {
      values.delete(key);
    },
  };
}

function createRowStore(): ReplicaRowStore {
  const rows = new Map<string, ReplicaRow>();
  const keyOf = (row: Pick<ReplicaRow, "serverId" | "kind" | "id">): string =>
    `${row.serverId}:${row.kind}:${row.id}`;
  return {
    open: async () => undefined,
    read: async (serverId, kinds, ids) => {
      const acceptedKinds = new Set(kinds);
      const acceptedIds = ids ? new Set(ids) : null;
      return [...rows.values()].filter(
        (row) =>
          row.serverId === serverId &&
          acceptedKinds.has(row.kind) &&
          (!acceptedIds || acceptedIds.has(row.id)),
      );
    },
    readIndex: async () =>
      [...new Set([...rows.values()].map((row) => row.serverId))].map((serverId) => ({
        serverId,
        rows: [...rows.values()]
          .filter((row) => row.serverId === serverId)
          .map((row) => ({
            serverId: row.serverId,
            kind: row.kind,
            id: row.id,
            bytes: row.payload.length,
          })),
      })),
    apply: async (changes) => {
      for (const deletion of changes.deletes) rows.delete(keyOf(deletion));
      for (const row of changes.upserts) rows.set(keyOf(row), row);
    },
    deleteHost: async (serverId) => {
      for (const [key, row] of rows) if (row.serverId === serverId) rows.delete(key);
    },
    renameHost: async (oldServerId, newServerId) => {
      for (const [key, row] of rows) {
        if (row.serverId !== oldServerId) continue;
        rows.delete(key);
        const next = { ...row, serverId: newServerId };
        rows.set(keyOf(next), next);
      }
    },
    clear: async () => rows.clear(),
  };
}

function host(serverId = "srv_registry"): HostProfile {
  const connection: HostConnection = {
    id: "direct:registry-memory:6767",
    type: "directTcp",
    endpoint: "registry-memory:6767",
  };
  return {
    serverId,
    label: "Registry memory host",
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections: [connection],
    preferredConnectionId: connection.id,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  };
}

function cachedAgent(serverId: string, clientId: string, clientName?: string): Agent {
  const payload = {
    id: "cached-agent",
    provider: "codex",
    cwd: "/repo",
    model: null,
    createdAt: "2026-12-30T00:00:00.000Z",
    updatedAt: "2026-12-30T00:00:00.000Z",
    lastUserMessageAt: null,
    status: "idle" as const,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: "Cached agent",
    labels: {},
    createdBy: { clientId, ...(clientName ? { clientName } : {}) },
    metadata: {},
  };
  return {
    ...normalizeAgentSnapshot(payload, serverId),
    projectPlacement: null,
  };
}

function deps(getClientId: () => Promise<string>): HostRuntimeControllerDeps {
  return {
    createClient: () => {
      throw new Error("network client creation is not part of this boot test");
    },
    connectToDaemon: async () => {
      throw new Error("network connection is not part of this boot test");
    },
    getClientId,
  };
}

async function bootStore(input: {
  storage: HostRuntimeStorage;
  replicaRowStore?: ReplicaRowStore;
  getClientId?: () => Promise<string>;
}): Promise<HostRuntimeStore> {
  const store = new HostRuntimeStore({
    storage: input.storage,
    ...(input.replicaRowStore ? { replicaRowStore: input.replicaRowStore } : {}),
    deps: deps(input.getClientId ?? (async () => "client-memory")),
  });
  await store.boot();
  return store;
}

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(globalThis, hintKey);
});

describe("HostRuntimeStore Wave234 registry bootstrap", () => {
  it("accepts only a valid web initial daemon hint and ignores native or malformed globals", () => {
    Reflect.set(globalThis, hintKey, { listen: " 127.0.0.1:6767 ", useTls: true });
    expect(readInitialDaemonConnectionHint({ isWebRuntime: true })).toEqual({
      listen: "127.0.0.1:6767",
      useTls: true,
    });
    expect(readInitialDaemonConnectionHint({ isWebRuntime: false })).toBeNull();

    Reflect.set(globalThis, hintKey, { listen: "   " });
    expect(readInitialDaemonConnectionHint({ isWebRuntime: true })).toBeNull();
    Reflect.set(globalThis, hintKey, { listen: 6767 });
    expect(readInitialDaemonConnectionHint({ isWebRuntime: true })).toBeNull();
  });

  it("copies an unreadable registry aside and still completes registry initialization", async () => {
    const storage = createStorage({ [registryKey]: "not-json", [e2eKey]: "1" });
    const store = await bootStore({ storage });

    expect(store.getHostRegistryStatus()).toBe("ready");
    expect(store.isHostRegistryLoaded()).toBe(true);
    expect(store.getHosts()).toEqual([]);
    expect(storage.values.get(`${registryKey}:unreadable`)).toBe("not-json");
    store.dispose();
  });

  it("backfills and persists a missing clientName from the matching cached agent", async () => {
    const profile = host();
    const storage = createStorage({
      [registryKey]: JSON.stringify([profile]),
      [e2eKey]: "1",
    });
    const rowStore = createRowStore();
    const cache = new ReplicaCache(rowStore, { clearLegacyCache: async () => undefined });
    const agent = cachedAgent(profile.serverId, "client-memory", "Phone");
    cache.setHosts([profile.serverId]);
    cache.replaceDirectoryBaseline(profile.serverId, {
      agents: new Map([[agent.id, agent]]),
      workspaces: new Map(),
      projects: new Map(),
    });
    await cache.flush();

    const store = await bootStore({ storage, replicaRowStore: rowStore });
    expect(store.getHosts()[0]?.clientName).toBe("Phone");
    expect(JSON.parse(storage.values.get(registryKey) ?? "null")[0].clientName).toBe("Phone");
    store.dispose();
  });

  it("leaves the registry unchanged when the cache has no matching client name", async () => {
    const profile = host("srv_no_cached_name");
    const original = JSON.stringify([profile]);
    const storage = createStorage({ [registryKey]: original, [e2eKey]: "1" });
    const rowStore = createRowStore();
    const cache = new ReplicaCache(rowStore, { clearLegacyCache: async () => undefined });
    const agent = cachedAgent(profile.serverId, "another-client", "Other device");
    cache.setHosts([profile.serverId]);
    cache.replaceDirectoryBaseline(profile.serverId, {
      agents: new Map([[agent.id, agent]]),
      workspaces: new Map(),
      projects: new Map(),
    });
    await cache.flush();

    const store = await bootStore({ storage, replicaRowStore: rowStore });
    expect(store.getHosts()[0]?.clientName).toBeUndefined();
    expect(storage.values.get(registryKey)).toBe(original);
    store.dispose();
  });

  it("recovers from a client-id lookup failure without blocking registry readiness or persistence", async () => {
    const profile = host("srv_client_id_error");
    const original = JSON.stringify([profile]);
    const storage = createStorage({ [registryKey]: original, [e2eKey]: "1" });
    const getClientId = vi.fn(async (): Promise<string> => {
      throw new Error("client id unavailable");
    });

    const store = await bootStore({ storage, getClientId });
    expect(getClientId).toHaveBeenCalledTimes(1);
    expect(store.getHostRegistryStatus()).toBe("ready");
    expect(store.getHosts()[0]?.clientName).toBeUndefined();
    expect(storage.values.get(registryKey)).toBe(original);
    store.dispose();
  });

  it("settles registry loading when the secondary configuration read fails", async () => {
    const storage: HostRuntimeStorage = {
      getItem: async (key) => {
        if (key === e2eKey) throw new Error("configuration unavailable");
        return null;
      },
      setItem: async () => undefined,
      removeItem: async () => undefined,
    };
    const store = await bootStore({ storage });

    expect(store.getHostRegistryStatus()).toBe("ready");
    expect(store.isHostRegistryLoaded()).toBe(true);
    expect(store.getHosts()).toEqual([]);
    store.dispose();
  });
});
