// @vitest-environment jsdom
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import {
  HostRuntimeStore,
  HostRuntimeStoreProvider,
  isHostRuntimeConnected,
  isHostRuntimeDirectoryLoading,
  useHostRuntimeAgentDirectoryStatus,
  useHostRuntimeLastError,
  useHostRuntimeSnapshot,
  useHosts,
  useHostsOnFirstConnection,
  type HostRuntimeSnapshot,
  type HostRuntimeStorage,
} from "./host-runtime";

vi.hoisted(async () => {
  const { indexedDB, IDBKeyRange } = await import("fake-indexeddb");
  vi.stubGlobal("indexedDB", indexedDB);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});

afterAll(() => vi.unstubAllGlobals());

function memoryStorage(): HostRuntimeStorage & { values: Map<string, string> } {
  const values = new Map<string, string>();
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

const clients: DaemonClient[] = [];

function offlineClient(): DaemonClient {
  const client = new DaemonClient({
    url: "ws://host-runtime-wave255.test",
    clientId: `host-runtime-wave255-${clients.length + 1}`,
    reconnect: { enabled: false },
  });
  clients.push(client);
  return client;
}

function snapshot(
  connectionStatus: HostRuntimeSnapshot["connectionStatus"],
  agentDirectoryStatus: HostRuntimeSnapshot["agentDirectoryStatus"],
): HostRuntimeSnapshot {
  return {
    serverId: "srv-wave255",
    activeConnectionId: null,
    activeConnection: null,
    connectionStatus,
    client: null,
    lastError: null,
    lastOnlineAt: null,
    agentDirectoryStatus,
    agentDirectoryError: null,
    hasEverLoadedAgentDirectory: false,
    hasEverSettledConnection: false,
    probeByConnectionId: new Map(),
    clientGeneration: 0,
    connectionEpoch: 0,
  };
}

function store(storage = memoryStorage()): HostRuntimeStore {
  return new HostRuntimeStore({
    storage,
    deps: {
      createClient: () => offlineClient(),
      connectToDaemon: async () => {
        throw new Error("Unexpected network connection");
      },
      getClientId: async () => "host-runtime-wave255",
    },
  });
}

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
});

it("adds a first host through the public mutation and persists its typed profile", async () => {
  const storage = memoryStorage();
  const runtime = store(storage);
  const notifications: string[][] = [];
  const unsubscribe = runtime.subscribeHostList(() => {
    notifications.push(runtime.getHosts().map((host) => host.serverId));
  });
  const existingClient = offlineClient();

  const profile = await runtime.upsertDirectConnection({
    serverId: "srv-wave255",
    endpoint: "127.0.0.1:6767",
    label: "Memory host",
    existingClient,
  });

  expect(profile.serverId).toBe("srv-wave255");
  expect(runtime.getHosts().map((host) => host.serverId)).toEqual(["srv-wave255"]);
  expect(runtime.getHosts()[0]?.label).toBe("Memory host");
  expect(notifications.at(-1)).toEqual(["srv-wave255"]);
  expect(storage.values.has("@paseo:daemon-registry")).toBe(true);
  unsubscribe();
});

it("removes a host and clears its runtime status without touching another host", async () => {
  const runtime = store();
  await runtime.upsertDirectConnection({
    serverId: "srv-one",
    endpoint: "127.0.0.1:6767",
    existingClient: offlineClient(),
  });
  await runtime.upsertDirectConnection({
    serverId: "srv-two",
    endpoint: "127.0.0.1:6768",
    existingClient: offlineClient(),
  });

  await runtime.removeHost("srv-one");

  expect(runtime.getHosts().map((host) => host.serverId)).toEqual(["srv-two"]);
  expect(runtime.getSnapshot("srv-one")).toBeNull();
  expect(runtime.getSnapshot("srv-two")?.serverId).toBe("srv-two");
});

it("projects connection and directory loading status from explicit runtime snapshots", () => {
  expect(isHostRuntimeConnected(null)).toBe(false);
  expect(isHostRuntimeDirectoryLoading(null)).toBe(true);
  expect(isHostRuntimeConnected(snapshot("online", "idle"))).toBe(true);
  expect(isHostRuntimeDirectoryLoading(snapshot("connecting", "initial_loading"))).toBe(true);
});

it("updates provider hooks through the public store and unsubscribes cleanly", async () => {
  const runtime = store();
  const wrapper = ({ children }: { children: ReactNode }) => {
    const providerProps = { store: runtime, children };
    return createElement(HostRuntimeStoreProvider, providerProps);
  };
  const view = renderHook(
    () => ({
      hosts: useHosts(),
      first: useHostsOnFirstConnection(["srv-hooks"]),
      snapshot: useHostRuntimeSnapshot("srv-hooks"),
      error: useHostRuntimeLastError("srv-hooks"),
      directory: useHostRuntimeAgentDirectoryStatus("srv-hooks"),
    }),
    { wrapper },
  );

  expect(view.result.current.first).toEqual(new Set(["srv-hooks"]));
  expect(view.result.current.snapshot).toBeNull();
  expect(view.result.current.error).toBeNull();
  expect(view.result.current.directory).toBe("idle");

  await act(async () => {
    await runtime.upsertDirectConnection({
      serverId: "srv-hooks",
      endpoint: "127.0.0.1:6770",
      label: "Hooks host",
      existingClient: offlineClient(),
    });
  });

  expect(view.result.current.snapshot?.serverId).toBe("srv-hooks");
  expect(view.result.current.snapshot?.connectionStatus).toBe("connecting");
  expect(view.result.current.error).toBeNull();
  expect(view.result.current.directory).toBe("idle");
  view.unmount();
  cleanup();
});
