import type { DesktopBrowserProxyStatusSnapshot } from "@/desktop/host";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface Connection {
  id: string;
  type: "directTcp";
  endpoint: string;
  display: string;
}

interface RuntimeSnapshot {
  serverId: string;
  activeConnection: Connection | null;
  activeConnectionId: string | null;
  connectionStatus: "online" | "offline";
  client: { createNetworkTunnelTicket: () => Promise<{ ticket: string }> } | null;
}

interface SessionState {
  sessions: Record<string, { serverInfo: { features: { networkTunnel: boolean } } }>;
}

type SessionListener = (state: SessionState, previous: SessionState) => void;

const serverId = "remote-1";
const firstConnection: Connection = {
  id: "tcp-first",
  type: "directTcp",
  endpoint: "10.0.0.5:6767",
  display: "10.0.0.5:6767",
};
const secondConnection: Connection = {
  id: "tcp-second",
  type: "directTcp",
  endpoint: "10.0.0.6:6767",
  display: "10.0.0.6:6767",
};

async function createHarness() {
  vi.resetModules();

  const eventHandlers = new Map<string, (payload: unknown) => void>();
  const runtimeListeners = new Set<() => void>();
  const hostListListeners = new Set<() => void>();
  const sessionListeners = new Set<SessionListener>();
  const calls = {
    ensure: [] as Array<{
      serverId: string;
      target: unknown;
      forceReconnect?: boolean;
    }>,
    update: [] as Array<{ serverId: string; target: unknown }>,
    release: [] as string[],
    deliveredTickets: [] as Array<{
      requestId: string;
      ticket?: string;
      error?: string;
    }>,
  };

  let hosts = [
    {
      serverId,
      password: "host-password",
      connections: [firstConnection, secondConnection],
    },
  ];
  let snapshot: RuntimeSnapshot = {
    serverId,
    activeConnection: firstConnection,
    activeConnectionId: firstConnection.id,
    connectionStatus: "online",
    client: {
      createNetworkTunnelTicket: vi.fn(async () => ({ ticket: "ticket-1" })),
    },
  };
  let sessionState: SessionState = {
    sessions: {
      [serverId]: { serverInfo: { features: { networkTunnel: true } } },
    },
  };

  const statusSnapshot = (): DesktopBrowserProxyStatusSnapshot => ({
    serverId,
    profilePartitions: { default: "persist:paseo-browser-host-1" },
    status: "ready" as const,
    error: null,
    socksPort: 41234,
  });

  const desktop = {
    events: {
      on: vi.fn((event: string, handler: (payload: unknown) => void) => {
        eventHandlers.set(event, handler);
      }),
    },
    browser: {
      ensureHostProxy: vi.fn(
        async (input: { serverId: string; target: unknown; forceReconnect?: boolean }) => {
          calls.ensure.push(input);
          return statusSnapshot();
        },
      ),
      updateHostProxyTarget: vi.fn(async (input: { serverId: string; target: unknown }) => {
        calls.update.push(input);
      }),
      releaseHostProxy: vi.fn(async (id: string) => {
        calls.release.push(id);
      }),
      deliverProxyTicket: vi.fn(
        async (input: { requestId: string; ticket?: string; error?: string }) => {
          calls.deliveredTickets.push(input);
        },
      ),
      profilePartition: "persist:paseo-browser-local",
    },
  };

  vi.doMock("@/constants/platform", () => ({ getIsElectron: () => true }));
  vi.doMock("@/desktop/host", () => ({ getDesktopHost: () => desktop }));
  vi.doMock("@/i18n/i18next", () => ({ i18n: { t: (key: string) => key } }));
  vi.doMock("@/runtime/host-runtime", () => ({
    getHostRuntimeStore: () => ({
      getHosts: () => hosts,
      getSnapshot: (id: string) => (id === serverId ? snapshot : null),
      subscribeAll: (listener: () => void) => {
        runtimeListeners.add(listener);
        return () => runtimeListeners.delete(listener);
      },
      subscribeHostList: (listener: () => void) => {
        hostListListeners.add(listener);
        return () => hostListListeners.delete(listener);
      },
    }),
  }));
  vi.doMock("@/stores/session-store", () => ({
    useSessionStore: {
      getState: () => sessionState,
      subscribe: (listener: SessionListener) => {
        sessionListeners.add(listener);
        return () => sessionListeners.delete(listener);
      },
    },
  }));

  const bridge = await import("./bridge");

  return {
    bridge,
    calls,
    desktop,
    statusSnapshot,
    emit(event: string, payload: unknown) {
      eventHandlers.get(event)?.(payload);
    },
    setConnection(connection: Connection) {
      const previous = sessionState;
      snapshot = {
        ...snapshot,
        activeConnection: connection,
        activeConnectionId: connection.id,
        connectionStatus: "online",
      };
      for (const listener of runtimeListeners) listener();
      for (const listener of sessionListeners) listener(sessionState, previous);
    },
    setOffline() {
      snapshot = { ...snapshot, connectionStatus: "offline" };
      for (const listener of runtimeListeners) listener();
    },
    setOnline() {
      snapshot = { ...snapshot, connectionStatus: "online" };
      for (const listener of runtimeListeners) listener();
    },
    removeHost() {
      hosts = [];
      for (const listener of hostListListeners) listener();
    },
    setTicketClient(client: RuntimeSnapshot["client"]) {
      snapshot = { ...snapshot, client };
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("browser proxy renderer bridge", () => {
  it("installs one in-memory Electron bridge and handles status and ticket failures", async () => {
    const { bridge, calls, desktop, emit, statusSnapshot, setTicketClient } = await createHarness();

    bridge.installBrowserProxyRendererBridge();
    bridge.installBrowserProxyRendererBridge();
    expect(desktop.events.on).toHaveBeenCalledTimes(2);

    const statusChanges: Array<DesktopBrowserProxyStatusSnapshot | null> = [];
    const unsubscribe = bridge.subscribeBrowserProxyStatus(serverId, () => {
      statusChanges.push(bridge.getCachedBrowserProxyStatus(serverId));
    });

    emit("browser-proxy-status", statusSnapshot());
    emit("browser-proxy-status", statusSnapshot());
    expect(bridge.getCachedBrowserProxyStatus(serverId)).toEqual(statusSnapshot());
    expect(statusChanges).toHaveLength(1);

    emit("browser-proxy-ticket-request", { requestId: "request-1", serverId });
    await Promise.resolve();
    expect(calls.deliveredTickets).toEqual([{ requestId: "request-1", ticket: "ticket-1" }]);

    setTicketClient(null);
    emit("browser-proxy-ticket-request", { requestId: "request-2", serverId });
    await Promise.resolve();
    expect(calls.deliveredTickets).toEqual([
      { requestId: "request-1", ticket: "ticket-1" },
      { requestId: "request-2", error: "workspace.terminal.hostDisconnected" },
    ]);

    unsubscribe();
    emit("browser-proxy-status", { ...statusSnapshot(), status: "error", error: "broken" });
    expect(statusChanges).toHaveLength(1);
  });

  it("updates a live target and force-reconnects after the tunnel path recovers", async () => {
    const { bridge, calls, setConnection, setOffline, setOnline } = await createHarness();

    const initial = await bridge.ensureHostBrowserProxy({
      serverId,
      target: "tcp://10.0.0.5:6767",
    });
    expect(initial).toEqual({
      serverId,
      profilePartitions: { default: "persist:paseo-browser-host-1" },
      status: "ready",
      error: null,
      socksPort: 41234,
    });
    expect(calls.ensure).toEqual([
      { serverId, target: "tcp://10.0.0.5:6767", forceReconnect: undefined },
    ]);

    setConnection(secondConnection);
    expect(calls.update).toEqual([{ serverId, target: "tcp://10.0.0.6:6767" }]);

    setOffline();
    expect(calls.ensure).toHaveLength(1);

    setOnline();
    await Promise.resolve();
    expect(calls.ensure).toEqual([
      { serverId, target: "tcp://10.0.0.5:6767", forceReconnect: undefined },
      { serverId, target: "tcp://10.0.0.6:6767", forceReconnect: true },
    ]);
  });

  it("releases the host proxy and clears cached state when the tracked host disappears", async () => {
    const { bridge, calls, emit, removeHost } = await createHarness();

    await bridge.ensureHostBrowserProxy({
      serverId,
      target: "tcp://10.0.0.5:6767",
    });
    emit("browser-proxy-status", {
      serverId,
      profilePartitions: { default: "persist:paseo-browser-host-1" },
      status: "ready",
      error: null,
      socksPort: 41234,
    });

    const statusChanges: Array<unknown> = [];
    const unsubscribe = bridge.subscribeBrowserProxyStatus(serverId, () => {
      statusChanges.push(bridge.getCachedBrowserProxyStatus(serverId));
    });

    removeHost();
    await Promise.resolve();
    expect(calls.release).toEqual([serverId]);
    expect(bridge.getCachedBrowserProxyStatus(serverId)).toBeNull();
    expect(statusChanges).toEqual([null]);

    unsubscribe();
    emit("browser-proxy-status", {
      serverId,
      profilePartitions: { default: "persist:paseo-browser-host-2" },
      status: "ready",
      error: null,
      socksPort: 41235,
    });
    expect(statusChanges).toEqual([null]);
  });
});
