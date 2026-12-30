import { afterEach, expect, test, vi } from "vitest";
import type { AppStateStatus } from "react-native";
import { defaultHostAppearance } from "@/hosts/appearance";
import { bindHostRuntimeAppState } from "@/navigation/host-runtime-bootstrap";
import { DaemonClient, type ConnectionState } from "@getpaseo/client/internal/daemon-client";
import type { HostConnection, HostProfile } from "@/types/host-connection";
import { subscriptionFixture } from "./subscription-fixture";
import {
  HostRuntimeController,
  HostRuntimeStore,
  type HostRuntimeControllerDeps,
} from "./host-runtime";

class LifecycleClient extends DaemonClient {
  constructor() {
    super({
      url: "ws://lifecycle.test/ws",
      clientId: "client-lifecycle",
      reconnect: { enabled: false },
    });
  }

  readonly stateChanges: ConnectionState[] = [];
  readonly reconnectEnabledChanges: boolean[] = [];
  readonly ensureConnectedOptions: Array<{ verify?: boolean } | undefined> = [];
  readonly fetchAgentsCalls: Array<Parameters<DaemonClient["observeAgents"]>[0]> = [];
  readonly fetchWorkspacesCalls: Array<Parameters<DaemonClient["observeWorkspaces"]>[0]> = [];
  readonly eventSubscriptions: Array<Parameters<DaemonClient["observeEvents"]>[0]> = [];
  connectCalls = 0;
  closeCalls = 0;
  ensureConnectedCalls = 0;
  activeAgentSubscriptions = 0;
  activeWorkspaceSubscriptions = 0;
  activeEventSubscriptions = 0;
  agentSubscriptionObservations = 0;
  workspaceSubscriptionObservations = 0;
  eventSubscriptionObservations = 0;
  latencyMs = 8;
  connectFailure: Error | null = null;
  private state: ConnectionState = { status: "idle" };
  private listeners = new Set<(state: ConnectionState) => void>();
  private agentWaiters = new Set<() => void>();
  private subscriptionWaiters = new Set<() => void>();
  get isConnected(): boolean {
    return this.state.status === "connected";
  }

  get lastError(): string | null {
    return this.state.status === "disconnected" ? (this.state.reason ?? null) : null;
  }

  get authFailureReason(): null {
    return null;
  }

  getConnectionState(): ConnectionState {
    return this.state;
  }

  getLastLivenessRttMs(): number | null {
    return this.isConnected ? this.latencyMs : null;
  }

  getLastServerInfoMessage(): ReturnType<DaemonClient["getLastServerInfoMessage"]> {
    return {
      status: "server_info",
      serverId: "srv_lifecycle",
      hostname: "lifecycle-host",
      version: "test",
      features: {
        ownedSubscriptions: true,
        connectedHosts: false,
        directorySync: false,
        projectList: false,
        workspaceLabels: false,
      },
    };
  }

  supportsBackgroundWorkspaces(): boolean {
    return false;
  }

  async connect(): Promise<void> {
    this.connectCalls += 1;
    if (this.connectFailure) throw this.connectFailure;
    this.setConnectionState({ status: "connected" });
  }

  async close(): Promise<void> {
    this.closeCalls += 1;
    this.setConnectionState({ status: "disconnected", reason: "client_closed" });
  }

  setReconnectEnabled(enabled: boolean): void {
    this.reconnectEnabledChanges.push(enabled);
  }

  ensureConnected(options?: { verify?: boolean }): void {
    this.ensureConnectedCalls += 1;
    this.ensureConnectedOptions.push(options);
    if (this.state.status !== "connected") this.setConnectionState({ status: "connected" });
  }

  async measureLatency(): Promise<number> {
    if (!this.isConnected) throw new Error("client is offline");
    return this.latencyMs;
  }

  setConnectionState(next: ConnectionState): void {
    this.state = next;
    this.stateChanges.push(next);
    for (const listener of this.listeners) listener(next);
  }

  subscribeConnectionStatus(listener: (state: ConnectionState) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  observeAgents(
    options: Parameters<DaemonClient["observeAgents"]>[0] = {},
  ): ReturnType<DaemonClient["observeAgents"]> {
    this.agentSubscriptionObservations += 1;
    this.activeAgentSubscriptions += 1;
    this.fetchAgentsCalls.push(options);
    this.notifySubscriptionWaiters();
    for (const waiter of this.agentWaiters) waiter();
    return subscriptionFixture(
      Promise.resolve({
        requestId: `agents-${this.fetchAgentsCalls.length}`,
        entries: [],
        pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
      }),
      () => {
        return () => {
          this.activeAgentSubscriptions -= 1;
          this.notifySubscriptionWaiters();
          this.notifyAgentWaiters();
        };
      },
    );
  }

  observeWorkspaces(
    options: Parameters<DaemonClient["observeWorkspaces"]>[0] = {},
  ): ReturnType<DaemonClient["observeWorkspaces"]> {
    this.workspaceSubscriptionObservations += 1;
    this.activeWorkspaceSubscriptions += 1;
    this.fetchWorkspacesCalls.push(options);
    this.notifySubscriptionWaiters();
    return subscriptionFixture(
      Promise.resolve({
        requestId: `workspaces-${this.fetchWorkspacesCalls.length}`,
        entries: [],
        pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
        emptyProjects: [],
      }),
      () => {
        return () => {
          this.activeWorkspaceSubscriptions -= 1;
          this.notifySubscriptionWaiters();
          this.notifyAgentWaiters();
        };
      },
    );
  }

  observeEvents(
    _events: Parameters<DaemonClient["observeEvents"]>[0],
    _options?: Parameters<DaemonClient["observeEvents"]>[1],
  ): ReturnType<DaemonClient["observeEvents"]> {
    this.eventSubscriptionObservations += 1;
    this.activeEventSubscriptions += 1;
    this.eventSubscriptions.push(_events);
    this.notifySubscriptionWaiters();
    return subscriptionFixture(
      Promise.resolve({ requestId: "events-1", subscriptionId: "events-subscription" }),
      () => {
        return () => {
          this.activeEventSubscriptions -= 1;
          this.notifySubscriptionWaiters();
          this.notifyAgentWaiters();
        };
      },
    );
  }

  waitForAgentFetch(count: number): Promise<void> {
    if (this.fetchAgentsCalls.length >= count) return Promise.resolve();
    return new Promise((resolve) => {
      const waiter = () => {
        if (this.fetchAgentsCalls.length < count) return;
        this.agentWaiters.delete(waiter);
        resolve();
      };
      this.agentWaiters.add(waiter);
    });
  }

  async waitForSubscriptionCounts(expected: {
    agents: number;
    workspaces: number;
    events: number;
  }): Promise<void> {
    await vi.waitFor(
      () => {
        expect({
          agents: this.activeAgentSubscriptions,
          workspaces: this.activeWorkspaceSubscriptions,
          events: this.activeEventSubscriptions,
        }).toEqual(expected);
      },
      { timeout: 1_000, interval: 10 },
    );
  }

  private notifySubscriptionWaiters(): void {
    for (const waiter of this.subscriptionWaiters) waiter();
  }

  private notifyAgentWaiters(): void {
    for (const waiter of this.agentWaiters) waiter();
  }
}

function directConnection(id: string): HostConnection {
  return { id, type: "directTcp", endpoint: `${id}.test:6767` };
}

function makeHost(
  serverId = "srv_lifecycle",
  connections: HostConnection[] = [directConnection("direct:primary")],
): HostProfile {
  return {
    serverId,
    label: "Lifecycle host",
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections,
    preferredConnectionId: connections[0]?.id ?? null,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  };
}

function createControllerFixture(input?: {
  host?: HostProfile;
  latencies?: Record<string, number | Error>;
  mountEvents?: string[];
}) {
  const host = input?.host ?? makeHost();
  const latencies = input?.latencies ?? {};
  const probeClients: LifecycleClient[] = [];
  const createdClients: LifecycleClient[] = [];
  const mountEvents = input?.mountEvents ?? [];
  const deps: HostRuntimeControllerDeps = {
    createClient: () => {
      const client = new LifecycleClient();
      createdClients.push(client);
      return client;
    },
    connectToDaemon: async ({ host: hostProfile, connection }) => {
      const latency = latencies[connection.id];
      if (latency instanceof Error) throw latency;
      const client = new LifecycleClient();
      client.latencyMs = latency ?? 8;
      client.setConnectionState({ status: "connected" });
      probeClients.push(client);
      return { client, serverId: hostProfile.serverId, hostname: null };
    },
    getClientId: async () => "client-lifecycle",
    mountClientHandlers: ({ connection }) => {
      mountEvents.push(`mount:${connection.id}`);
      return () => mountEvents.push(`unmount:${connection.id}`);
    },
  };
  const controller = new HostRuntimeController({ host, deps });
  return { controller, deps, probeClients, createdClients, mountEvents };
}

function createStoreFixture(client: LifecycleClient, host = makeHost()) {
  const store = new HostRuntimeStore({
    deps: {
      createClient: () => client,
      connectToDaemon: async ({ host: hostProfile }) => ({
        client,
        serverId: hostProfile.serverId,
        hostname: hostProfile.label ?? null,
      }),
      getClientId: async () => "client-store-lifecycle",
    },
  });
  store.syncHosts([host], {
    initialConnectionByServerId: new Map([
      [host.serverId, { connectionId: host.connections[0]!.id, existingClient: client }],
    ]),
  });
  return { store, host };
}

async function waitForOnline(store: HostRuntimeStore, serverId: string): Promise<void> {
  if (store.getSnapshot(serverId)?.connectionStatus === "online") return;
  await new Promise<void>((resolve) => {
    const unsubscribe = store.subscribe(serverId, () => {
      if (store.getSnapshot(serverId)?.connectionStatus !== "online") return;
      unsubscribe();
      resolve();
    });
  });
}

const controllers: HostRuntimeController[] = [];
const stores: HostRuntimeStore[] = [];

afterEach(async () => {
  for (const store of stores.splice(0).toReversed()) {
    store.syncHosts([]);
  }
  for (const controller of controllers.splice(0).toReversed()) await controller.stop();
  vi.useRealTimers();
});

test("keeps the active client through reconnect transitions and advances the connection epoch", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const fixture = createControllerFixture();
  controllers.push(fixture.controller);
  await fixture.controller.start({ autoProbe: false });
  const client = fixture.controller.getClient();
  if (!(client instanceof LifecycleClient)) throw new Error("Expected an active lifecycle client");
  const initial = fixture.controller.getSnapshot();
  expect(initial).toMatchObject({
    activeConnectionId: "direct:primary",
    connectionStatus: "online",
    client,
    connectionEpoch: 1,
  });
  const initialOnlineAt = initial.lastOnlineAt;
  if (!initialOnlineAt) throw new Error("Expected an initial online timestamp");

  client.setConnectionState({ status: "disconnected", reason: "transport reset" });
  expect(fixture.controller.getSnapshot()).toMatchObject({
    activeConnectionId: "direct:primary",
    connectionStatus: "error",
    lastError: "transport reset",
    client,
    connectionEpoch: 1,
  });

  vi.setSystemTime(new Date("2026-12-28T00:00:01.000Z"));
  client.setConnectionState({ status: "connected" });
  expect(fixture.controller.getSnapshot()).toMatchObject({
    activeConnectionId: "direct:primary",
    connectionStatus: "online",
    lastError: null,
    client,
    lastOnlineAt: "2026-12-28T00:00:01.000Z",
    connectionEpoch: 2,
  });
  expect(fixture.controller.getSnapshot().lastOnlineAt).not.toBe(initialOnlineAt);
});

test("treats an intentional client close as offline and clears the active client on stop", async () => {
  const fixture = createControllerFixture();
  controllers.push(fixture.controller);
  await fixture.controller.start({ autoProbe: false });
  const client = fixture.controller.getClient();
  if (!(client instanceof LifecycleClient)) throw new Error("Expected an active lifecycle client");

  client.setConnectionState({ status: "disconnected", reason: "client_closed" });
  expect(fixture.controller.getSnapshot()).toMatchObject({
    activeConnectionId: "direct:primary",
    connectionStatus: "offline",
    lastError: null,
    client,
  });

  await fixture.controller.stop();
  expect(fixture.controller.getSnapshot()).toMatchObject({
    activeConnectionId: null,
    activeConnection: null,
    connectionStatus: "offline",
    client: null,
  });
});

test("hands off to a new connection only after disposing the old client and its handlers", async () => {
  const first = directConnection("direct:primary");
  const second = directConnection("direct:backup");
  const mountEvents: string[] = [];
  const fixture = createControllerFixture({
    host: makeHost("srv_lifecycle", [first, second]),
    latencies: { [first.id]: 5, [second.id]: 30 },
    mountEvents,
  });
  controllers.push(fixture.controller);
  await fixture.controller.start({ autoProbe: false });
  const previousClient = fixture.controller.getClient();
  if (!(previousClient instanceof LifecycleClient)) {
    throw new Error("Expected the first connection to be active");
  }
  const previousFake = previousClient;

  await fixture.controller.activateConnection({ connectionId: second.id });
  const nextClient = fixture.controller.getClient();
  if (!nextClient) throw new Error("Expected the backup connection to be active");
  expect(nextClient).not.toBe(previousClient);
  expect(fixture.controller.getSnapshot()).toMatchObject({
    activeConnectionId: second.id,
    connectionStatus: "online",
    client: nextClient,
    clientGeneration: 2,
  });
  expect(previousFake.closeCalls).toBe(1);
  expect(previousFake.reconnectEnabledChanges).toEqual([true]);
  if (!(nextClient instanceof LifecycleClient))
    throw new Error("Expected the backup lifecycle client");
  expect(nextClient.reconnectEnabledChanges).toEqual([true]);
  expect(mountEvents).toEqual([`mount:${first.id}`, `unmount:${first.id}`, `mount:${second.id}`]);
});

test("adopts an existing connected client without creating or reconnecting another client", async () => {
  const existing = new LifecycleClient();
  existing.setConnectionState({ status: "connected" });
  const fixture = createControllerFixture();
  controllers.push(fixture.controller);

  await fixture.controller.start({
    autoProbe: false,
    initialConnection: {
      connectionId: "direct:primary",
      existingClient: existing,
    },
  });

  expect(fixture.createdClients).toEqual([]);
  expect(existing.connectCalls).toBe(0);
  expect(existing.reconnectEnabledChanges).toEqual([true]);
  expect(fixture.controller.getSnapshot()).toMatchObject({
    activeConnectionId: "direct:primary",
    connectionStatus: "online",
    client: existing,
    clientGeneration: 1,
  });
});

test("stopping while a probe is awaiting connection closes the late client and prevents activation", async () => {
  let pendingProbeResolve: (value: {
    client: LifecycleClient;
    serverId: string;
    hostname: string | null;
  }) => void = () => undefined;
  const deferred = new Promise<{
    client: LifecycleClient;
    serverId: string;
    hostname: string | null;
  }>((resolve) => {
    pendingProbeResolve = resolve;
  });
  const lateClient = new LifecycleClient();
  const host = makeHost();
  const fixture = createControllerFixture({ host });
  let probeStartedResolve: () => void = () => undefined;
  const probeStarted = new Promise<void>((resolve) => {
    probeStartedResolve = resolve;
  });
  const deps: HostRuntimeControllerDeps = {
    ...fixture.deps,
    connectToDaemon: async () => {
      probeStartedResolve();
      return deferred;
    },
  };
  const controller = new HostRuntimeController({ host, deps });
  controllers.push(controller);

  const starting = controller.start({ autoProbe: false });
  await probeStarted;
  await controller.stop();
  lateClient.setConnectionState({ status: "connected" });
  pendingProbeResolve({ client: lateClient, serverId: host.serverId, hostname: null });
  await starting;

  expect(controller.getSnapshot()).toMatchObject({
    activeConnectionId: null,
    connectionStatus: "offline",
    client: null,
  });
  expect(lateClient.closeCalls).toBe(1);
});

test("coalesces concurrent probe cycles into one connection probe", async () => {
  const fixture = createControllerFixture();
  controllers.push(fixture.controller);
  const first = fixture.controller.runProbeCycleNow();
  const second = fixture.controller.runProbeCycleNow();
  await Promise.all([first, second]);
  expect(fixture.probeClients).toHaveLength(1);
  expect(fixture.controller.getSnapshot().connectionStatus).toBe("online");
});

test("records a failed handoff as an error and disables reconnect on the failed client", async () => {
  const fixture = createControllerFixture();
  controllers.push(fixture.controller);
  await fixture.controller.start({ autoProbe: false });
  const failed = new LifecycleClient();
  failed.connectFailure = new Error("backup refused the connection");
  const deps: HostRuntimeControllerDeps = {
    ...fixture.deps,
    createClient: () => failed,
  };
  const controller = new HostRuntimeController({ host: makeHost(), deps });
  controllers.push(controller);

  await controller.activateConnection({ connectionId: "direct:primary" });
  expect(controller.getSnapshot()).toMatchObject({
    activeConnectionId: "direct:primary",
    connectionStatus: "error",
    lastError: "backup refused the connection",
    client: null,
  });
  expect(failed.reconnectEnabledChanges).toEqual([true, false]);
  expect(failed.closeCalls).toBe(1);
});

test("foregrounding the store verifies and reconnects every disconnected host without changing hidden sockets", async () => {
  const clientA = new LifecycleClient();
  const clientB = new LifecycleClient();
  clientA.setConnectionState({ status: "connected" });
  clientB.setConnectionState({ status: "connected" });
  const hostA = makeHost("srv_a", [directConnection("direct:a")]);
  const hostB = makeHost("srv_b", [directConnection("direct:b")]);
  const store = new HostRuntimeStore({
    deps: {
      createClient: () => clientA,
      connectToDaemon: async ({ host }) => ({
        client: host.serverId === hostA.serverId ? clientA : clientB,
        serverId: host.serverId,
        hostname: host.label,
      }),
      getClientId: async () => "client-store-lifecycle",
    },
  });
  stores.push(store);
  store.syncHosts([hostA, hostB], {
    initialConnectionByServerId: new Map([
      [hostA.serverId, { connectionId: hostA.connections[0]!.id, existingClient: clientA }],
      [hostB.serverId, { connectionId: hostB.connections[0]!.id, existingClient: clientB }],
    ]),
  });
  await waitForOnline(store, hostA.serverId);
  await waitForOnline(store, hostB.serverId);

  store.setAppVisible(false);
  clientA.setConnectionState({ status: "disconnected", reason: "background drop" });
  clientB.setConnectionState({ status: "disconnected", reason: "background drop" });
  expect(clientA.ensureConnectedCalls).toBe(0);
  expect(clientB.ensureConnectedCalls).toBe(0);
  expect(store.getSnapshot(hostA.serverId)?.connectionStatus).toBe("error");
  expect(store.getSnapshot(hostB.serverId)?.connectionStatus).toBe("error");

  store.setAppVisible(true);
  expect(clientA.ensureConnectedCalls).toBe(1);
  expect(clientB.ensureConnectedCalls).toBe(1);
  expect(clientA.ensureConnectedOptions).toEqual([{ verify: true }]);
  expect(clientB.ensureConnectedOptions).toEqual([{ verify: true }]);
  expect(store.getSnapshot(hostA.serverId)?.connectionStatus).toBe("online");
  expect(store.getSnapshot(hostB.serverId)?.connectionStatus).toBe("online");
});

test("directory demand keeps shared subscriptions until the final owner releases", async () => {
  const client = new LifecycleClient();
  client.setConnectionState({ status: "connected" });
  const fixture = createStoreFixture(client);
  stores.push(fixture.store);
  await waitForOnline(fixture.store, fixture.host.serverId);

  const baseline = {
    agents: client.activeAgentSubscriptions,
    workspaces: client.activeWorkspaceSubscriptions,
    events: client.activeEventSubscriptions,
    agentObservations: client.agentSubscriptionObservations,
    workspaceObservations: client.workspaceSubscriptionObservations,
    eventObservations: client.eventSubscriptionObservations,
  };
  const releaseFirst = fixture.store.acquireDirectoryDemand(fixture.host.serverId);
  await client.waitForSubscriptionCounts({
    agents: baseline.agents + 1,
    workspaces: baseline.workspaces + 1,
    events: baseline.events + 2,
  });
  expect(client.eventSubscriptions.slice(baseline.eventObservations)).toEqual([
    ["project.update"],
    ["script_status_update"],
  ]);
  const releaseSecond = fixture.store.acquireDirectoryDemand(fixture.host.serverId);
  expect(client.agentSubscriptionObservations).toBe(baseline.agentObservations + 1);
  expect(client.workspaceSubscriptionObservations).toBe(baseline.workspaceObservations + 1);
  expect(client.eventSubscriptionObservations).toBe(baseline.eventObservations + 2);

  releaseFirst();
  await client.waitForSubscriptionCounts({
    agents: baseline.agents + 1,
    workspaces: baseline.workspaces + 1,
    events: baseline.events + 2,
  });

  releaseSecond();
  await client.waitForSubscriptionCounts({
    agents: baseline.agents,
    workspaces: baseline.workspaces,
    events: baseline.events,
  });
});

test("releases old directory subscriptions and reattaches demand after a client reconnect", async () => {
  const client = new LifecycleClient();
  client.setConnectionState({ status: "connected" });
  const fixture = createStoreFixture(client);
  stores.push(fixture.store);
  await waitForOnline(fixture.store, fixture.host.serverId);
  const baseline = {
    agents: client.activeAgentSubscriptions,
    workspaces: client.activeWorkspaceSubscriptions,
    events: client.activeEventSubscriptions,
    agentObservations: client.agentSubscriptionObservations,
    workspaceObservations: client.workspaceSubscriptionObservations,
    eventObservations: client.eventSubscriptionObservations,
  };
  const release = fixture.store.acquireDirectoryDemand(fixture.host.serverId);
  await client.waitForSubscriptionCounts({
    agents: baseline.agents + 1,
    workspaces: baseline.workspaces + 1,
    events: baseline.events + 2,
  });
  const firstDemandEventObservations = client.eventSubscriptionObservations;

  client.setConnectionState({ status: "disconnected", reason: "transport reset" });
  await client.waitForSubscriptionCounts({
    agents: baseline.agents,
    workspaces: baseline.workspaces,
    events: baseline.events,
  });
  client.setConnectionState({ status: "connected" });
  await client.waitForSubscriptionCounts({
    agents: baseline.agents + 1,
    workspaces: baseline.workspaces + 1,
    events: baseline.events + 2,
  });

  expect(client.agentSubscriptionObservations).toBe(baseline.agentObservations + 2);
  expect(client.workspaceSubscriptionObservations).toBe(baseline.workspaceObservations + 2);
  expect(client.eventSubscriptionObservations).toBe(firstDemandEventObservations + 2);
  expect(client.eventSubscriptions.slice(firstDemandEventObservations)).toEqual([
    ["project.update"],
    ["script_status_update"],
  ]);
  release();
  await client.waitForSubscriptionCounts({
    agents: baseline.agents,
    workspaces: baseline.workspaces,
    events: baseline.events,
  });
});

test("binds foreground changes to store visibility and removes the observer cleanly", () => {
  const visibility: boolean[] = [];
  let listener: (state: AppStateStatus) => void = () => {
    throw new Error("App-state listener not registered");
  };
  let removed = 0;
  const unbind = bindHostRuntimeAppState(
    { setAppVisible: (visible) => visibility.push(visible) },
    {
      currentState: "background",
      addEventListener: (_event, next) => {
        listener = next;
        return { remove: () => removed++ };
      },
    },
  );
  listener("inactive");
  listener("active");
  unbind();

  expect(visibility).toEqual([false, false, true]);
  expect(removed).toBe(1);
});
