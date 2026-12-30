import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { DaemonClient, type ConnectionState } from "@getpaseo/client/internal/daemon-client";
import { defaultHostAppearance } from "@/hosts/appearance";
import type { HostConnection, HostProfile } from "@/types/host-connection";
import type { HostDirectory, HostSummary } from "@getpaseo/protocol/hosts";
import {
  getFailedStartupSettings,
  useStagedProviderSwitchStore,
} from "@/composer/provider-switch/store";
import type {
  AgentSnapshotPayload,
  ScriptStatusUpdateMessage,
  WorkspaceScriptPayload,
} from "@getpaseo/protocol/messages";
import { normalizeWorkspaceDescriptor, useSessionStore } from "@/stores/session-store";
import {
  HostRuntimeController,
  HostRuntimeStore,
  type HostRuntimeControllerDeps,
} from "./host-runtime";
import { subscriptionFixture } from "./subscription-fixture";

vi.hoisted(async () => {
  const { indexedDB, IDBKeyRange } = await import("fake-indexeddb");
  vi.stubGlobal("indexedDB", indexedDB);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});
afterAll(() => {
  vi.unstubAllGlobals();
});

class ConnectionHarness extends DaemonClient {
  private state: ConnectionState = { status: "idle" };
  private listeners = new Set<(state: ConnectionState) => void>();
  closeCalls = 0;

  constructor(readonly name: string) {
    super({
      url: `ws://${name}.offline/ws`,
      clientId: `client-${name}`,
      reconnect: { enabled: false },
    });
  }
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
  async connect(): Promise<void> {
    this.emit({ status: "connected" });
  }
  async close(): Promise<void> {
    this.closeCalls += 1;
    this.emit({ status: "disconnected", reason: "client_closed" });
  }
  readonly reconnectChanges: boolean[] = [];
  setReconnectEnabled(enabled: boolean): void {
    this.reconnectChanges.push(enabled);
  }
  captureStatusDelivery() {
    const queued = [...this.listeners];
    if (!queued.length) throw new Error("No status subscriber to capture");
    return (state: ConnectionState) => {
      for (const listener of queued) listener(state);
    };
  }
  get statusListenerCount() {
    return this.listeners.size;
  }
  subscribeConnectionStatus(listener: (state: ConnectionState) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }
  emit(state: ConnectionState): void {
    this.state = state;
    for (const listener of this.listeners) listener(state);
  }
}

class PendingConnection extends ConnectionHarness {
  readonly connecting = Promise.withResolvers<void>();
  readonly handshake = Promise.withResolvers<void>();
  async connect() {
    this.connecting.resolve();
    await this.handshake.promise;
    await super.connect();
  }
}

class LatencyClient extends ConnectionHarness {
  readonly measurements: number[] = [];
  readonly sample = Promise.withResolvers<number>();
  heartbeat: number | null = null;
  getLastLivenessRttMs() {
    return this.heartbeat;
  }
  measureLatency(input?: { timeoutMs?: number }) {
    this.measurements.push(input?.timeoutMs ?? 0);
    return this.sample.promise;
  }
}

type ScriptList = Awaited<ReturnType<DaemonClient["listWorkspaceScripts"]>>;

class ScriptClient extends ConnectionHarness {
  readonly observations: Array<Parameters<DaemonClient["observeEvents"]>[0]> = [];
  readonly released: number[] = [];
  readonly deliveries: Array<(message: ScriptStatusUpdateMessage) => void> = [];
  readonly requests: string[] = [];
  readonly firstRead = Promise.withResolvers<ScriptList>();
  readonly firstRequested = Promise.withResolvers<void>();
  readonly recovered = Promise.withResolvers<ScriptList>();
  readonly recoveryRequested = Promise.withResolvers<void>();

  observeEvents(
    events: Parameters<DaemonClient["observeEvents"]>[0],
  ): ReturnType<DaemonClient["observeEvents"]> {
    const index = this.observations.push(events);
    const observation = subscriptionFixture(
      Promise.resolve({ requestId: `events-${index}`, subscriptionId: `source-${index}` }),
      () => () => {
        this.released.push(index);
      },
    );
    return {
      ...observation,
      subscribe: (observer) => {
        // Model a delivery already queued by the transport before release.
        this.deliveries.push((message) => observer.update(message));
        return observation.subscribe(observer);
      },
    };
  }
  listWorkspaceScripts(workspaceId: string) {
    this.requests.push(workspaceId);
    if (this.requests.length === 1) {
      this.firstRequested.resolve();
      return this.firstRead.promise;
    }
    this.recoveryRequested.resolve();
    return this.recovered.promise;
  }
}

function workspace(id: string) {
  return normalizeWorkspaceDescriptor({
    id,
    projectId: "project",
    projectDisplayName: "Repo",
    projectRootPath: "/repo",
    workspaceDirectory: `/repo/${id}`,
    projectKind: "git",
    workspaceKind: "local_checkout",
    name: id,
    status: "done",
    statusEnteredAt: null,
    activityAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
  });
}

function makeHost(connections: HostConnection[]): HostProfile {
  return {
    serverId: "upstream-lane-d",
    label: "Upstream lane host",
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections,
    preferredConnectionId: connections[0]?.id ?? null,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  };
}

function connection(id: string): HostConnection {
  return { id, type: "directTcp", endpoint: `${id}.offline:6767` };
}

function deps(): HostRuntimeControllerDeps {
  return {
    createClient: () => new ConnectionHarness("created"),
    connectToDaemon: async () => {
      throw new Error("offline probe");
    },
    getClientId: async () => "upstream-client",
  };
}

async function addOnlineHost(
  store: HostRuntimeStore,
  serverId: string,
  client: ConnectionHarness,
  endpoint = `${client.name}.offline:6767`,
) {
  client.emit({ status: "connected" });
  const online = Promise.withResolvers<void>();
  const unsubscribe = store.subscribe(serverId, () => {
    if (
      store.getSnapshot(serverId)?.connectionStatus === "online" &&
      store.getClient(serverId) === client
    )
      online.resolve();
  });
  try {
    await store.upsertDirectConnection({
      serverId,
      endpoint,
      existingClient: client,
    });
    await online.promise;
  } finally {
    unsubscribe();
  }
}

function offlineRuntime(overrides: Partial<HostRuntimeControllerDeps> = {}) {
  const storage = new Map<string, string>();
  return new HostRuntimeStore({
    deps: { ...deps(), ...overrides },
    storage: {
      getItem: async (key) => storage.get(key) ?? null,
      setItem: async (key, value) => {
        storage.set(key, value);
      },
      removeItem: async (key) => {
        storage.delete(key);
      },
    },
    revokePushNotifications: async () => {},
    onHostTrustReset: () => {},
  });
}

describe("host runtime upstream D70 behavior", () => {
  const controllers: HostRuntimeController[] = [];
  const stores: HostRuntimeStore[] = [];
  afterEach(async () => {
    for (const store of stores.splice(0)) {
      store.syncHosts([]);
      store.dispose();
    }
    for (const controller of controllers.splice(0).toReversed()) await controller.stop();
  });

  it("removes an active connection when the host update no longer contains it", async () => {
    const active = new ConnectionHarness("active");
    active.emit({ status: "connected" });
    const controller = new HostRuntimeController({
      host: makeHost([connection("active"), connection("backup")]),
      deps: deps(),
    });
    controllers.push(controller);
    await controller.activateConnection({ connectionId: "active", existingClient: active });

    await controller.updateHost(makeHost([connection("backup")]));
    expect(active.closeCalls).toBe(1);
    expect(controller.getSnapshot()).toMatchObject({
      activeConnectionId: null,
      activeConnection: null,
      connectionStatus: "offline",
      client: null,
    });
  });

  it("propagates a disconnect and a later reconnect from the same selected client", async () => {
    const client = new ConnectionHarness("reconnect");
    client.emit({ status: "connected" });
    const controller = new HostRuntimeController({
      host: makeHost([connection("reconnect")]),
      deps: deps(),
    });
    controllers.push(controller);
    await controller.activateConnection({ connectionId: "reconnect", existingClient: client });

    client.emit({ status: "disconnected", reason: "socket closed" });
    expect(controller.getSnapshot()).toMatchObject({
      connectionStatus: "error",
      lastError: "socket closed",
      client,
    });
    client.emit({ status: "connected" });
    expect(controller.getSnapshot()).toMatchObject({
      connectionStatus: "online",
      lastError: null,
      client,
    });
  });

  it("keeps the active transport when a host refresh leaves the selected connection unchanged", async () => {
    const current = new ConnectionHarness("current");
    current.emit({ status: "connected" });
    const controller = new HostRuntimeController({
      host: makeHost([connection("current")]),
      deps: deps(),
    });
    controllers.push(controller);
    await controller.activateConnection({ connectionId: "current", existingClient: current });

    await controller.updateHost(makeHost([connection("current")]));
    expect(current.closeCalls).toBe(0);
    expect(controller.getSnapshot()).toMatchObject({
      activeConnectionId: "current",
      connectionStatus: "online",
      client: current,
    });
  });
  it("keeps the working socket through failed and superseded handshakes, then rejects queued old status deliveries", async () => {
    const live = new ConnectionHarness("live");
    const failed = new PendingConnection("failed");
    const slow = new PendingConnection("slow");
    const winner = new PendingConnection("winner");
    const candidates = [failed, slow, winner];
    const mounts: string[] = [];
    const host = makeHost([connection("shared")]);
    const controller = new HostRuntimeController({
      host,
      deps: {
        ...deps(),
        createClient: () => {
          const candidate = candidates.shift();
          if (!candidate) throw new Error("Unexpected connection attempt");
          return candidate;
        },
        mountClientHandlers: ({ client }) => {
          if (!(client instanceof ConnectionHarness)) throw new Error("Expected offline client");
          mounts.push(`attach:${client.name}`);
          return () => {
            mounts.push(`detach:${client.name}`);
          };
        },
      },
    });
    controllers.push(controller);
    await live.connect();
    await controller.activateConnection({ connectionId: "shared", existingClient: live });
    const deliverOld = live.captureStatusDelivery();
    const states = new Set<string>();
    const off = controller.subscribe(() => {
      states.add(controller.getSnapshot().connectionStatus);
    });
    const failure = controller.updateHost({ ...host, password: "fixture-1" });
    await failed.connecting.promise;
    expect(failed.reconnectChanges).toEqual([false]);
    failed.handshake.reject(new Error("handshake interrupted"));
    await failure;
    expect(failed.closeCalls).toBe(1);
    expect(controller.getClient()).toBe(live);
    expect(live.closeCalls).toBe(0);
    const first = controller.updateHost({ ...host, password: "fixture-2" });
    await slow.connecting.promise;
    const latest = controller.updateHost({ ...host, password: "fixture-3" });
    await winner.connecting.promise;
    expect(controller.getClient()).toBe(live);
    expect(mounts).toEqual(["attach:live"]);
    winner.handshake.resolve();
    await controller.waitForHostUpdate();
    await latest;
    expect(winner.reconnectChanges).toEqual([false, true]);
    expect(live.closeCalls).toBe(1);
    expect(live.statusListenerCount).toBe(0);
    expect(controller.getSnapshot()).toMatchObject({
      clientGeneration: 2,
      connectionEpoch: 2,
      activeConnectionId: "shared",
      connectionStatus: "online",
    });
    const selected = controller.getSnapshot();
    slow.handshake.resolve();
    await first;
    deliverOld({ status: "disconnected", reason: "delayed old failure" });
    expect(controller.getSnapshot()).toBe(selected);
    expect(controller.getClient()).toBe(winner);
    expect(slow.reconnectChanges).toEqual([false]);
    expect(slow.closeCalls).toBe(1);
    expect(states).toEqual(new Set(["online"]));
    expect(mounts).toEqual(["attach:live", "detach:live", "attach:winner"]);
    off();
    const deliverWinner = winner.captureStatusDelivery();
    await controller.stop();
    deliverWinner({ status: "connected" });
    expect(controller.getSnapshot()).toMatchObject({
      connectionStatus: "offline",
      client: null,
      connectionEpoch: 2,
    });
    expect(mounts).toEqual(["attach:live", "detach:live", "attach:winner", "detach:winner"]);
  });

  it("does not publish a delayed RTT from a replaced client with the same endpoint or tear down on a failed ping", async () => {
    const original = new LatencyClient("before");
    const replacement = new LatencyClient("after");
    const controller = new HostRuntimeController({
      host: makeHost([connection("same")]),
      deps: deps(),
    });
    controllers.push(controller);
    await controller.refreshActiveLatency();
    await original.connect();
    await controller.activateConnection({ connectionId: "same", existingClient: original });
    const stale = controller.refreshActiveLatency();
    expect(original.measurements).toEqual([3000]);
    await replacement.connect();
    await controller.activateConnection({ connectionId: "same", existingClient: replacement });
    const ping = controller.refreshActiveLatency();
    replacement.sample.reject(new Error("no pong"));
    await ping;
    expect(controller.getSnapshot().probeByConnectionId.size).toBe(0);
    expect(controller.getClient()).toBe(replacement);
    expect(replacement.closeCalls).toBe(0);
    replacement.heartbeat = 23;
    await controller.refreshActiveLatency();
    original.sample.resolve(401);
    await stale;
    replacement.heartbeat = 72;
    await controller.refreshActiveLatency();
    expect(controller.getSnapshot().probeByConnectionId).toEqual(
      new Map([["same", { status: "available", latencyMs: 23 }]]),
    );
    expect(replacement.measurements).toEqual([3000]);
    expect(controller.getSnapshot().connectionStatus).toBe("online");
  });

  it("closes an unowned adopted socket on client-id failure and ignores a rejection after stop", async () => {
    const id = Promise.withResolvers<string>();
    const host = makeHost([connection("candidate")]);
    const active = new HostRuntimeController({
      host,
      deps: { ...deps(), getClientId: () => id.promise },
    });
    const stopped = new HostRuntimeController({
      host,
      deps: { ...deps(), getClientId: () => id.promise },
    });
    controllers.push(active, stopped);
    const invalid = new ConnectionHarness("invalid");
    await active.activateConnection({ connectionId: "removed", existingClient: invalid });
    expect(invalid.closeCalls).toBe(1);
    const pending = new ConnectionHarness("pending");
    const removed = new ConnectionHarness("removed");
    const first = active.activateConnection({ connectionId: "candidate", existingClient: pending });
    const second = stopped.activateConnection({
      connectionId: "candidate",
      existingClient: removed,
    });
    await stopped.stop();
    const offline = stopped.getSnapshot();
    id.reject(new Error("identity store unavailable"));
    await Promise.all([first, second]);
    expect(active.getSnapshot()).toMatchObject({
      connectionStatus: "error",
      lastError: "Failed to resolve client id: identity store unavailable",
      client: null,
      clientGeneration: 0,
      connectionEpoch: 0,
    });
    expect(stopped.getSnapshot()).toBe(offline);
    expect(offline.connectionStatus).toBe("offline");
    expect([pending.closeCalls, removed.closeCalls]).toEqual([1, 1]);
    expect([pending.statusListenerCount, removed.statusListenerCount]).toEqual([0, 0]);
  });

  it("replays only retained script demand on reconnect and isolates the prior epoch's delayed snapshot and push", async () => {
    const store = offlineRuntime();
    stores.push(store);
    const serverId = "scripts-server";
    const client = new ScriptClient("scripts");
    await addOnlineHost(store, serverId, client);
    store.acceptWorkspaceSnapshots(serverId, [workspace("app"), workspace("tools")]);
    const scripts = (id: string) => session(serverId).workspaces.get(id)?.scripts;
    const baseline = session(serverId).historySyncGeneration;
    const releaseApp = store.acquireScriptStatusDemand(serverId, "app");
    await client.firstRequested.promise;
    expect(client.requests).toEqual(["app"]);
    client.emit({ status: "disconnected", reason: "lost network" });
    expect(client.released).toEqual([1]);
    expect(store.getSnapshot(serverId)).toMatchObject({
      connectionStatus: "error",
      lastError: "lost network",
      connectionEpoch: 1,
    });
    const offlineSince = store.getConnectionStatusSince(serverId);
    const releaseTools = store.acquireScriptStatusDemand(serverId, "tools");
    releaseApp();
    client.emit({ status: "connecting", attempt: 2 });
    expect(store.getSnapshot(serverId)).toMatchObject({
      connectionStatus: "connecting",
      lastError: null,
      agentDirectoryStatus: "initial_loading",
    });
    expect(store.getConnectionStatusSince(serverId)).toBe(offlineSince);
    expect(session(serverId).historySyncGeneration).toBe(baseline);
    client.emit({ status: "connected" });
    await client.recoveryRequested.promise;
    expect(client.observations).toEqual([["script_status_update"], ["script_status_update"]]);
    expect(client.requests).toEqual(["app", "tools"]);
    expect(store.getSnapshot(serverId)).toMatchObject({
      clientGeneration: 1,
      connectionEpoch: 2,
      connectionStatus: "online",
    });
    expect(session(serverId).historySyncGeneration).toBe(baseline + 1);
    const running: WorkspaceScriptPayload = {
      scriptName: "build",
      type: "script",
      hostname: "build.offline",
      port: null,
      proxyUrl: null,
      lifecycle: "running",
      health: null,
      exitCode: null,
      terminalId: "term-current",
    };
    client.recovered.resolve({
      requestId: "fresh",
      workspaceId: "tools",
      scripts: [running],
      error: null,
    });
    await client.recovered.promise;
    expect(scripts("tools")).toEqual([running]);
    client.firstRead.resolve({
      requestId: "old",
      workspaceId: "app",
      scripts: [running],
      error: null,
    });
    await client.firstRead.promise;
    client.deliveries[0]({
      type: "script_status_update",
      payload: { workspaceId: "tools", scripts: [] },
    });
    expect(scripts("app")).toEqual([]);
    expect(scripts("tools")).toEqual([running]);
    const stopped: WorkspaceScriptPayload = { ...running, lifecycle: "stopped", exitCode: 0 };
    client.deliveries[1]({
      type: "script_status_update",
      payload: { workspaceId: "tools", scripts: [stopped] },
    });
    expect(scripts("tools")).toEqual([stopped]);
    releaseTools();
    expect(client.released).toEqual([1, 2]);
    client.emit({ status: "disposed" });
    expect(store.getSnapshot(serverId)).toMatchObject({
      connectionStatus: "offline",
      lastError: null,
      agentDirectoryStatus: "idle",
    });
    client.emit({ status: "connected" });
    expect(client.observations).toHaveLength(2);
    expect(session(serverId).historySyncGeneration).toBe(baseline + 2);
  });

  it("moves the live session and both sets of listeners to a learned identity and drops the old directory", async () => {
    const store = offlineRuntime();
    stores.push(store);
    const client = new ScriptClient("identity");
    const placeholder = "pending-host";
    const serverId = "learned-host";
    await addOnlineHost(store, placeholder, client);
    const release = store.acquireScriptStatusDemand(placeholder, "old-workspace");
    await client.firstRequested.promise;
    const oldListener = vi.fn();
    const newListener = vi.fn();
    store.subscribe(placeholder, oldListener);
    const unsubscribe = store.subscribe(serverId, newListener);
    const hostList = vi.fn();
    const stopList = store.subscribeHostList(hostList);
    const since = store.getConnectionStatusSince(placeholder);
    store.reconcileServerId(placeholder, serverId);
    expect(store.getHosts().map((host) => host.serverId)).toEqual([serverId]);
    expect(store.getEarliestOnlineHostServerId()).toBe(serverId);
    expect(store.getSnapshot(placeholder)).toBeNull();
    expect(store.getConnectionStatusSince(placeholder)).toBeNull();
    expect(store.getConnectionStatusSince(serverId)).toBe(since);
    expect(store.getClient(serverId)).toBe(client);
    expect(useSessionStore.getState().sessions[placeholder]).toBeUndefined();
    expect(useSessionStore.getState().sessions[serverId].client).toBe(client);
    expect(client.released).toEqual([1]);
    expect(client.closeCalls).toBe(0);
    expect(hostList).toHaveBeenCalledTimes(1);
    release();
    client.firstRead.resolve({
      requestId: "before-rekey",
      workspaceId: "old-workspace",
      scripts: [],
      error: null,
    });
    await client.firstRead.promise;
    await expect(store.refreshDirectories(placeholder)).rejects.toThrow(
      `Unknown host runtime for serverId ${placeholder}`,
    );
    store.acceptWorkspaceSnapshots(serverId, [workspace("new-workspace")]);
    expect([...useSessionStore.getState().sessions[serverId].workspaces.keys()]).toEqual([
      "new-workspace",
    ]);
    oldListener.mockClear();
    newListener.mockClear();
    client.emit({ status: "disconnected", reason: "restarting" });
    expect(oldListener).toHaveBeenCalledTimes(1);
    expect(newListener).toHaveBeenCalledTimes(1);
    unsubscribe();
    stopList();
    client.emit({ status: "connected" });
    expect(oldListener).toHaveBeenCalledTimes(2);
    expect(newListener).toHaveBeenCalledTimes(1);
    expect(client.observations).toEqual([["script_status_update"]]);
    const delayed = client.captureStatusDelivery();
    await store.removeHost(serverId);
    delayed({ status: "connected" });
    expect(hostList).toHaveBeenCalledTimes(1);
    expect(store.getHosts()).toEqual([]);
    expect(store.getClient(serverId)).toBeNull();
    expect(useSessionStore.getState().sessions[serverId]).toBeUndefined();
    expect(client.closeCalls).toBe(1);
    expect(client.statusListenerCount).toBe(0);
  });
});

const observedAt = "2026-12-09T11:00:00.000Z";
function snapshot(id: string, title: string): AgentSnapshotPayload {
  return {
    id,
    title,
    provider: "codex",
    cwd: "/repo",
    model: null,
    createdAt: observedAt,
    updatedAt: observedAt,
    lastUserMessageAt: null,
    status: "idle",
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
    labels: {},
  };
}
function session(serverId: string) {
  const value = useSessionStore.getState().getSession(serverId);
  if (!value) throw new Error(`Expected a live session for ${serverId}`);
  return value;
}
function hostProfile(store: HostRuntimeStore, id: string) {
  const host = store.getHosts().find((profile) => profile.serverId === id);
  if (!host) throw new Error(`Expected registered host ${id}`);
  return host;
}
function registration(id: string, target: string | null, key: string): HostSummary {
  return {
    registrationId: id,
    serverId: target,
    label: target,
    source: { id: "fixture", key },
    metadata: { team: "blue" },
    enabled: true,
    status: "online",
    targetDescription: "offline",
    lastOnlineAt: observedAt,
    nextRetryAt: null,
    error: null,
  };
}
function directory(origin: string, hosts: HostSummary[]): HostDirectory {
  return { self: { serverId: origin, label: origin }, hosts };
}
class ReportingClient extends ConnectionHarness {
  version = "0.22.4";
  advertisesHosts = false;
  readonly applied: Parameters<DaemonClient["applyAgentConfig"]>[] = [];
  constructor(
    name: string,
    readonly reportId: string,
  ) {
    super(name);
  }
  getLastServerInfoMessage(): ReturnType<DaemonClient["getLastServerInfoMessage"]> {
    if (!this.isConnected) return null;
    return {
      status: "server_info",
      serverId: this.reportId,
      hostname: this.name,
      version: this.version,
      features: {
        connectedHosts: this.advertisesHosts,
        workspaceMultiplicity: true,
        ownedSubscriptions: true,
        unarchiveAgent: true,
      },
    };
  }
  async applyAgentConfig(...args: Parameters<DaemonClient["applyAgentConfig"]>) {
    this.applied.push(args);
    return null;
  }
}
class Gateway extends ReportingClient {
  advertisesHosts = true;
  readonly initial = Promise.withResolvers<HostDirectory>();
  readonly released = vi.fn();
  private receive?: (
    event: Extract<
      import("@getpaseo/protocol/messages").SessionOutboundMessage,
      { type: "hosts.changed" }
    >,
  ) => void;
  observeHosts(): ReturnType<DaemonClient["observeHosts"]> {
    return subscriptionFixture(this.initial.promise, (receive) => {
      this.receive = receive;
      return () => {
        this.receive = undefined;
        this.released();
      };
    });
  }
  publish(hosts: HostSummary[]) {
    if (!this.receive) throw new Error("Gateway has no active directory observation");
    this.receive({
      type: "hosts.changed",
      payload: { subscriptionId: "fleet", directory: directory(this.reportId, hosts) },
    });
  }
}
class LocalReporter extends ReportingClient {
  relayEnabled = false;
  offers = 0;
  async getDaemonPairingOffer(): ReturnType<DaemonClient["getDaemonPairingOffer"]> {
    this.offers += 1;
    return {
      requestId: `offer-${this.offers}`,
      url: `offline:fixture-${this.offers}`,
      relayEnabled: this.relayEnabled,
    };
  }
}
class RemoteReporter extends ReportingClient {
  registrations: HostSummary[] = [];
  readonly changes: Parameters<DaemonClient["updateHost"]>[] = [];
  readonly removals: string[] = [];
  readonly additions: Parameters<DaemonClient["addHost"]>[0][] = [];
  listCalls = 0;
  pendingDirectory?: Promise<HostDirectory>;
  async listHosts() {
    this.listCalls++;
    return this.pendingDirectory ?? directory(this.reportId, this.registrations);
  }
  async addHost(
    input: Parameters<DaemonClient["addHost"]>[0],
  ): ReturnType<DaemonClient["addHost"]> {
    this.additions.push(input);
    return registration("created", "local", "local");
  }
  async updateHost(
    ...args: Parameters<DaemonClient["updateHost"]>
  ): ReturnType<DaemonClient["updateHost"]> {
    this.changes.push(args);
    return registration(args[0], "local", "local");
  }
  async removeHost(id: string) {
    this.removals.push(id);
  }
}

type Page = Awaited<ReturnType<DaemonClient["fetchAgentTimeline"]>>;
function timelinePage(seq: number, text: string): Page {
  const cursor = { epoch: "history", seq };
  return {
    requestId: `page-${seq}`,
    agentId: "shared",
    agent: null,
    direction: "tail",
    projection: "projected",
    epoch: "history",
    reset: false,
    staleCursor: false,
    gap: false,
    window: { minSeq: 1, maxSeq: seq, nextSeq: seq + 1 },
    startCursor: cursor,
    endCursor: cursor,
    hasOlder: false,
    hasNewer: false,
    entries: [
      {
        provider: "codex",
        timestamp: observedAt,
        seqStart: seq,
        seqEnd: seq,
        sourceSeqRanges: [{ startSeq: seq, endSeq: seq }],
        collapsed: [],
        item: { type: "assistant_message", text },
      },
    ],
    error: null,
  };
}
class TimelineClient extends ReportingClient {
  readonly pages: Array<Page | Promise<Page>> = [];
  readonly reads: Parameters<DaemonClient["fetchAgentTimeline"]>[] = [];
  readonly details: Parameters<DaemonClient["getAgentTimelineItemDetail"]>[] = [];
  async fetchAgentTimeline(...args: Parameters<DaemonClient["fetchAgentTimeline"]>): Promise<Page> {
    this.reads.push(args);
    const next = this.pages.shift();
    if (!next) throw new Error("Unexpected extra timeline read");
    return next;
  }
  async getAgentTimelineItemDetail(
    ...args: Parameters<DaemonClient["getAgentTimelineItemDetail"]>
  ): ReturnType<DaemonClient["getAgentTimelineItemDetail"]> {
    this.details.push(args);
    return {
      agentId: args[0],
      epoch: args[1].epoch,
      entry: null,
      staleCursor: true,
      error: null,
      requestId: "detail",
    };
  }
}
function installOwner(store: HostRuntimeStore, serverId: string) {
  const owner = store.createViewedTimelineOwner(serverId, {
    canCheckFreshness: () => false,
    readCursor: () => undefined,
    observe: () => ({ ready: Promise.resolve(), release: async () => {} }),
    fetchPage: async (agentId, request, options) => {
      const { page, outcome } = await store.fetchAgentTimelinePage(
        serverId,
        agentId,
        request,
        options,
      );
      return { endCursor: page.endCursor, hasNewer: page.hasNewer, outcome };
    },
    fetchLatestTail: async (agentId) => {
      await store.fetchAgentTimeline(serverId, agentId, { direction: "tail" });
    },
    reportError: (error) => {
      throw error;
    },
  });
  useSessionStore.getState().setViewedTimelineSync(serverId, owner);
  return owner;
}

class ArchiveClient extends ReportingClient {
  readonly batches: Parameters<DaemonClient["closeItems"]>[0][] = [];
  readonly restored: string[] = [];
  readonly answer = Promise.withResolvers<Awaited<ReturnType<DaemonClient["closeItems"]>>>();
  closeItems(input: Parameters<DaemonClient["closeItems"]>[0]) {
    this.batches.push(input);
    return this.answer.promise;
  }
  async unarchiveAgent(agentId: string) {
    this.restored.push(agentId);
  }
}

describe("host store commands across independent daemon sessions", () => {
  const stores: HostRuntimeStore[] = [];
  const owners: ReturnType<typeof installOwner>[] = [];
  function createStore(overrides: Partial<HostRuntimeControllerDeps> = {}) {
    const store = offlineRuntime(overrides);
    stores.push(store);
    return store;
  }
  function own(store: HostRuntimeStore, serverId: string) {
    const owner = installOwner(store, serverId);
    owners.push(owner);
    return owner;
  }
  afterEach(() => {
    for (const owner of owners.splice(0)) owner.dispose();
    for (const store of stores.splice(0)) {
      store.syncHosts([]);
      store.dispose();
    }
    for (const id of ["east", "west"])
      useStagedProviderSwitchStore.getState().setFailedStartupSettings(id, "shared", null);
  });

  it("preserves a peer's direct route as two gateways independently add and withdraw it, ignoring a superseded directory answer", async () => {
    const store = createStore();
    const direct = new ReportingClient("builder", "child");
    const first = new Gateway("east-gateway", "east");
    const west = new Gateway("west-gateway", "west");
    await addOnlineHost(store, "child", direct);
    await addOnlineHost(store, "east", first);
    await addOnlineHost(store, "west", west);
    const east = new Gateway("east-gateway", "east");
    await addOnlineHost(store, "east", east);
    expect(first.released).toHaveBeenCalledTimes(1);
    const stale = directory("east", [registration("gone", "stale-node", "gone")]);
    first.initial.resolve(stale);
    const shared = registration("shared", "child", "builder");
    const eastOnly = registration("east-only", "worker", "worker");
    east.initial.resolve(
      directory("east", [
        shared,
        eastOnly,
        registration("self", "east", "ignored"),
        registration("unknown", null, "pending"),
      ]),
    );
    await Promise.all([first.initial.promise, east.initial.promise]);
    west.initial.resolve(directory("west", [shared]));
    await west.initial.promise;
    const routes = () =>
      hostProfile(store, "child")
        .connections.map((route) => route.id)
        .sort();
    expect(
      store
        .getHosts()
        .map((profile) => profile.serverId)
        .sort(),
    ).toEqual(["child", "east", "west", "worker"]);
    expect(routes()).toEqual(["direct:builder.offline:6767", "via:east", "via:west"]);
    expect(hostProfile(store, "east").connections.map((route) => route.id)).toEqual([
      "direct:east-gateway.offline:6767",
    ]);
    expect(hostProfile(store, "worker").connections).toEqual([
      { id: "via:east", type: "routed", originServerId: "east" },
    ]);
    east.publish([]);
    expect(routes()).toEqual(["direct:builder.offline:6767", "via:west"]);
    expect(store.getSnapshot("worker")).toBeNull();
    expect(useSessionStore.getState().getSession("worker")).toBeUndefined();
    west.publish([]);
    expect(routes()).toEqual(["direct:builder.offline:6767"]);
    expect(hostProfile(store, "child").preferredConnectionId).toBe("direct:builder.offline:6767");
    expect(store.getClient("child")).toBe(direct);
    expect(direct.closeCalls).toBe(0);
    await store.removeHost("east");
    expect(east.released).toHaveBeenCalledTimes(1);
    expect(west.released).toHaveBeenCalledTimes(0);
    await store.removeHost("west");
    expect(west.released).toHaveBeenCalledTimes(1);
  });

  it("keeps edits atomic on a wrong-host probe and applies staged startup settings only to the corrected client", async () => {
    const original = new ReportingClient("primary", "east");
    const west = new ReportingClient("peer", "west");
    const wrong = new ReportingClient("foreign", "west");
    const replacement = new ReportingClient("relocated", "east");
    replacement.version = "0.23.0";
    const attempts = [wrong, replacement];
    const selected = Promise.withResolvers<void>();
    const store = createStore({
      connectToDaemon: async ({ connection: candidateRoute }) => {
        if (candidateRoute.id !== "edited") throw new Error("Only the edited route is available");
        const client = attempts.shift();
        if (!client) throw new Error("Unexpected extra probe");
        await client.connect();
        return { client, serverId: client.reportId, hostname: client.name };
      },
    });
    await addOnlineHost(store, "east", original);
    await addOnlineHost(store, "west", west);
    await store.renameHost("east", "Build farm");
    const saved = hostProfile(store, "east");
    const edit = {
      serverId: "east",
      connection: connection("edited"),
      replaceConnectionId: "direct:primary.offline:6767",
    };
    await expect(
      store.probeAndUpdateHostConnection({ ...edit, serverId: "missing" }),
    ).rejects.toThrow("Host missing was not found");
    await expect(store.probeAndUpdateHostConnection(edit)).rejects.toMatchObject({
      code: "host_update_target_mismatch",
      message: "The connection belongs to a different host",
    });
    expect(wrong.closeCalls).toBe(1);
    expect(hostProfile(store, "east")).toBe(saved);
    expect(session("east").client).toBe(original);
    const stop = store.subscribe("east", () => {
      if (store.getClient("east") === replacement) selected.resolve();
    });
    const { profile } = await store.probeAndUpdateHostConnection(edit);
    await selected.promise;
    stop();
    expect(profile).toMatchObject({
      label: "Build farm",
      connections: [edit.connection],
      preferredConnectionId: "edited",
    });
    expect(original.closeCalls).toBe(1);
    expect(session("east").client).toBe(replacement);
    expect(session("east").serverInfo).toMatchObject({ hostname: "relocated", version: "0.23.0" });
    expect(session("west").serverInfo).toMatchObject({ hostname: "peer", version: "0.22.4" });
    const staged = useStagedProviderSwitchStore.getState();
    staged.setFailedStartupSettings("east", "shared", {
      provider: "codex",
      bundle: { modelId: "edited-model" },
      errorMessage: "interrupted",
    });
    staged.setFailedStartupSettings("west", "shared", {
      provider: "codex",
      bundle: { modelId: "sibling-model" },
      errorMessage: "pending",
    });
    expect(await store.recoverFailedStartupSettings("unknown", "shared", "retry")).toBe(false);
    expect(await store.recoverFailedStartupSettings("east", "shared", "retry")).toBe(true);
    expect(replacement.applied).toEqual([
      ["shared", { modelId: "edited-model" }, { expectedProvider: "codex" }],
    ]);
    expect(getFailedStartupSettings("east", "shared")).toBeNull();
    expect(getFailedStartupSettings("west", "shared")?.errorMessage).toBe("pending");
    expect(await store.recoverFailedStartupSettings("west", "shared", "discard")).toBe(true);
    expect(getFailedStartupSettings("west", "shared")).toBeNull();
    expect(west.applied).toEqual([]);
    expect(original.applied).toEqual([]);
  });

  it("rejects unavailable sharing targets, refreshes just the owned registration on reconnect and leaves manual registrations intact", async () => {
    const store = createStore();
    const local = new LocalReporter("local-desktop", "local");
    const remote = new RemoteReporter("remote", "other");
    await addOnlineHost(store, "other", remote);
    await expect(store.setRemoteLocalHostAccess("unknown", true)).rejects.toThrow(
      "Host unknown was not found",
    );
    await expect(store.setRemoteLocalHostAccess("other", true)).rejects.toThrow(
      "The local daemon is not available.",
    );
    await addOnlineHost(store, "local", local, "localhost:23760");
    await expect(store.setRemoteLocalHostAccess("local", true)).rejects.toThrow(
      "Choose a remote host before sharing the local daemon.",
    );
    await expect(store.setRemoteLocalHostSameUserOnly("other", true)).rejects.toThrow(
      "Pair this remote host with --name before enabling same-user local execution.",
    );
    remote.emit({ status: "disconnected", reason: "unavailable" });
    await expect(store.setRemoteLocalHostAccess("other", true)).rejects.toThrow(
      "The remote host is offline.",
    );
    remote.emit({ status: "connected" });
    local.emit({ status: "disconnected", reason: "asleep" });
    await expect(store.setRemoteLocalHostAccess("other", true)).rejects.toThrow(
      "The local daemon is offline.",
    );
    local.emit({ status: "connected" });
    expect(remote.listCalls).toBe(0);
    await expect(store.setRemoteLocalHostAccess("other", true)).rejects.toThrow(
      "Enable Relay on the local daemon before sharing it with a remote host.",
    );
    expect(hostProfile(store, "other").remoteLocalHost).toBeUndefined();
    local.relayEnabled = true;
    await store.setRemoteLocalHostAccess("other", true);
    expect(remote.additions).toEqual([
      {
        sourceKey: "local",
        connection: "offline:fixture-2",
        label: hostProfile(store, "local").label,
        metadata: { autoRegistered: "local", onlySameUser: "false" },
      },
    ]);
    const automatic = registration("automatic", "retired-local", "local");
    automatic.metadata.autoRegistered = "local";
    remote.registrations = [{ ...automatic, enabled: false }];
    await expect(store.setRemoteLocalHostSameUserOnly("other", false)).rejects.toThrow(
      "The remote host has disabled this local host registration.",
    );
    expect(remote.changes).toEqual([]);
    const waiting = Promise.withResolvers<HostDirectory>();
    remote.pendingDirectory = waiting.promise;
    remote.emit({ status: "disconnected", reason: "restart" });
    remote.emit({ status: "connected" });
    local.emit({ status: "disconnected", reason: "restart" });
    local.emit({ status: "connected" });
    expect(remote.listCalls).toBe(4);
    remote.registrations = [
      automatic,
      registration("manual", "local", "local"),
      registration("unrelated", "another", "another"),
    ];
    waiting.resolve(directory("other", remote.registrations));
    await vi.waitFor(() =>
      expect(remote.changes).toEqual([
        [
          "automatic",
          {
            connection: "offline:fixture-3",
            label: hostProfile(store, "local").label,
            replaceIdentity: true,
            metadata: { team: "blue", autoRegistered: "local", onlySameUser: "false" },
          },
        ],
      ]),
    );
    remote.pendingDirectory = undefined;
    remote.emit({ status: "disconnected", reason: "gone" });
    await expect(store.setRemoteLocalHostAccess("other", false)).rejects.toThrow(
      "The remote host is offline.",
    );
    expect(hostProfile(store, "other").remoteLocalHost?.enabled).toBe(true);
    remote.emit({ status: "connected" });
    await store.setRemoteLocalHostAccess("other", false);
    expect(remote.removals).toEqual(["automatic"]);
    expect(hostProfile(store, "other").remoteLocalHost).toEqual({
      enabled: false,
      localServerId: "local",
      onlySameUser: false,
    });
  });
  it("isolates cancellation tokens, late turn closures and local snapshot removal for equal agent IDs on two hosts", async () => {
    const store = createStore();
    for (const id of ["east", "west"]) {
      await addOnlineHost(store, id, new ReportingClient(id, id));
      store.acceptProjectSnapshot(id, {
        projectId: "project",
        projectKey: "repo",
        projectDisplayName: `Repo ${id}`,
        projectRootPath: "/repo",
        projectCustomName: null,
        projectKind: "git",
      });
      store.acceptWorkspaceSnapshots(id, [workspace("checkout")]);
      store.acceptFetchedAgent(id, {
        agent: { ...snapshot("shared", id), workspaceId: "checkout" },
        project: null,
      });
      store.applyAgentTurnLiveness(id, "shared", {
        type: "stream_open",
        turn: { turnId: "initial", startedAt: new Date(observedAt) },
      });
    }
    const east = () => session("east").agents.get("shared");
    const west = () => session("west").agents.get("shared");
    const first = store.beginAgentCancellation("east", "shared");
    const second = store.beginAgentCancellation("east", "shared");
    const peer = store.beginAgentCancellation("west", "shared");
    expect([first, second, peer]).toEqual([1, 2, 3]);
    store.settleAgentCancellation("east", "shared", first);
    store.settleAgentCancellation("west", "shared", second);
    expect(east()?.turn).toEqual({
      phase: "open",
      turnId: "initial",
      startedAt: new Date(observedAt),
      cancellationRequestId: second,
    });
    expect(west()?.turn).toMatchObject({ phase: "open", cancellationRequestId: peer });
    store.applyAgentTurnLiveness("east", "shared", [
      { type: "stream_close", turnId: "initial", nextTurnPending: true },
      { type: "stream_open", turn: { turnId: "next", startedAt: null } },
      { type: "stream_close", turnId: "initial" },
    ]);
    store.settleAgentCancellation("east", "shared", second);
    expect(east()?.turn).toEqual({
      phase: "open",
      turnId: "next",
      startedAt: null,
      cancellationRequestId: null,
    });
    store.archiveAgentSnapshot("west", "shared", observedAt);
    expect(west()?.archivedAt).toEqual(new Date(observedAt));
    expect(west()?.turn).toEqual({ phase: "idle", cancellationRequestId: null });
    const saved = east();
    if (!saved) throw new Error("Current agent absent");
    store.restoreAgentSnapshot("east", "shared", undefined);
    expect(east()).toBeUndefined();
    store.restoreAgentSnapshot("east", "shared", saved);
    expect(east()).toEqual(saved);
    store.removeWorkspaceSnapshot("east", "checkout");
    expect([...session("east").workspaces.keys()]).toEqual([]);
    expect([...session("west").workspaces.keys()]).toEqual(["checkout"]);
    await store.removeHost("east");
    expect(store.tryAcceptAgentSnapshot("east", saved)).toBeNull();
    expect(() => store.acceptAgentSnapshot("east", saved)).toThrow(
      "Unknown host runtime for serverId east",
    );
    expect(west()?.title).toBe("west");
  });

  it("retries only pages behind a retirement and does not publish a stale or overflowing response into the resident timeline", async () => {
    const store = createStore();
    const client = new TimelineClient("timeline", "east");
    await addOnlineHost(store, "east", client);
    own(store, "east");
    const start = {
      ...timelinePage(6, "new baseline"),
      retirements: [{ seq: 5, retireFromSeq: 3 }],
    };
    expect(store.applyAgentTimelinePage("east", "shared", start)).toBe(true);
    const cursor = () => session("east").agentTimelineCursor.get("shared");
    expect(cursor()).toMatchObject({ epoch: "history", startSeq: 6, endSeq: 6 });
    const original = session("east").agentStreamTail.get("shared");
    expect(original).toMatchObject([{ kind: "assistant_message", text: "new baseline" }]);
    const stale = timelinePage(4, "retired");
    expect(store.applyAgentTimelinePage("east", "shared", stale)).toBe(false);
    const request: Parameters<DaemonClient["fetchAgentTimeline"]>[1] = {
      direction: "tail",
      wholeTurns: true,
      projection: "projected",
    };
    client.pages.push(stale, stale, stale);
    await expect(store.fetchAgentTimelinePage("east", "shared", request)).rejects.toThrow(
      "Timeline page for shared stayed behind a rewind",
    );
    expect(client.reads).toEqual([
      ["shared", request],
      ["shared", request],
      ["shared", request],
    ]);
    expect(session("east").agentStreamTail.get("shared")).toBe(original);
    const overflow: Page = { ...timelinePage(7, "partial"), direction: "after", hasNewer: true };
    client.pages.push(overflow);
    await expect(
      store.fetchAgentTimelinePage(
        "east",
        "shared",
        { direction: "after", cursor: { epoch: "history", seq: 6 } },
        { discardOnOverflow: true },
      ),
    ).resolves.toEqual({ page: overflow, outcome: "overflow" });
    expect(cursor()?.endSeq).toBe(6);
    const corrected = timelinePage(8, "authoritative");
    client.pages.push(stale, corrected);
    await expect(store.fetchAgentTimeline("east", "shared", request)).resolves.toEqual(corrected);
    expect(client.reads).toHaveLength(6);
    expect(cursor()?.endSeq).toBe(8);
    expect(session("east").agentStreamTail.get("shared")?.at(-1)).toMatchObject({
      kind: "assistant_message",
      text: "authoritative",
    });
  });

  it("shares a pending prefetch with the reader but discards it if the chat owner changes before the response", async () => {
    const store = createStore();
    const client = new TimelineClient("reader", "east");
    await addOnlineHost(store, "east", client);
    const request: Parameters<DaemonClient["fetchAgentTimeline"]>[1] = {
      direction: "tail",
      limit: 12,
    };
    const page = timelinePage(2, "former owner");
    expect(store.applyAgentTimelinePage("east", "shared", page)).toBe(false);
    const before = own(store, "east");
    const delayed = Promise.withResolvers<Page>();
    client.pages.push(delayed.promise);
    const prefetch = store.prefetchAgentTimelinePage("east", "shared", request);
    const read = store.fetchAgentTimelinePage("east", "shared", request);
    expect(client.reads).toEqual([["shared", request]]);
    before.dispose();
    owners.pop();
    own(store, "east");
    delayed.resolve(page);
    await expect(prefetch).resolves.toEqual(page);
    await expect(read).resolves.toEqual({ page, outcome: "discarded" });
    expect(session("east").agentTimelineCursor.has("shared")).toBe(false);
    const fresh = timelinePage(3, "current owner");
    client.pages.push(fresh);
    await expect(store.fetchAgentTimelinePage("east", "shared", request)).resolves.toEqual({
      page: fresh,
      outcome: "applied",
    });
    const cursor = { epoch: "history", seq: 1 };
    const detailOptions = { toolCall: { callId: "call-1", name: "shell" }, timeout: 1400 };
    await expect(
      store.fetchAgentTimelineItemDetail("east", "shared", cursor, detailOptions),
    ).resolves.toEqual({
      requestId: "detail",
      agentId: "shared",
      epoch: "history",
      entry: null,
      error: null,
      staleCursor: true,
    });
    expect(client.details).toEqual([["shared", cursor, detailOptions]]);
    client.emit({ status: "disconnected", reason: "suspended" });
    await expect(store.prefetchAgentTimelinePage("east", "shared", request)).rejects.toThrow(
      "Host east is not connected",
    );
    expect(client.reads).toHaveLength(2);
    expect(session("east").agentTimelineCursor.get("shared")?.endSeq).toBe(3);
    await store.removeHost("east");
    await expect(store.fetchAgentTimelinePage("east", "shared", request)).rejects.toThrow(
      "Unknown host runtime for serverId east",
    );
    await expect(store.fetchAgentTimelineItemDetail("east", "shared", cursor)).rejects.toThrow(
      "Unknown host runtime for serverId east",
    );
    await expect(store.prepareAgentTimeline("east", "shared")).rejects.toThrow(
      "Unknown host runtime for serverId east",
    );
  });

  it("partitions a cross-host archive batch, rolls back only a refused entry and sends the inverse command to its owning daemon", async () => {
    const store = createStore();
    const east = new ArchiveClient("east", "east");
    const west = new ArchiveClient("west", "west");
    await addOnlineHost(store, "east", east);
    await addOnlineHost(store, "west", west);
    for (const id of ["east", "west"])
      store.acceptFetchedAgent(id, { agent: snapshot("shared", id), project: null });
    store.acceptFetchedAgent("east", { agent: snapshot("busy", "editing"), project: null });
    const failed = vi.fn();
    const changed = vi.fn();
    const stop = store.subscribeAgentArchive(changed);
    store.setAgentArchiveDesiredBatch([
      { serverId: "east", agentId: "shared", desired: "archived" },
      { serverId: "east", agentId: "busy", desired: "archived", onError: failed },
      { serverId: "west", agentId: "shared", desired: "archived" },
    ]);
    expect(store.getPendingArchiveAgentKeys()).toEqual(
      new Set(["east:shared", "east:busy", "west:shared"]),
    );
    expect(store.isAgentArchiving("east", "busy")).toBe(true);
    expect(session("east").agents.get("busy")?.archivedAt).toBeInstanceOf(Date);
    store.flushAgentArchives();
    east.answer.resolve({
      requestId: "close-east",
      agents: [{ agentId: "shared", archivedAt: observedAt }],
      failedAgents: [{ agentId: "busy", error: "pending edits" }],
      terminals: [],
    });
    west.answer.resolve({
      requestId: "close-west",
      agents: [{ agentId: "shared", archivedAt: observedAt }],
      terminals: [],
    });
    await Promise.all([
      store.whenAgentArchiveSettled("east", "shared"),
      store.whenAgentArchiveSettled("east", "busy"),
      store.whenAgentArchiveSettled("west", "shared"),
    ]);
    expect(east.batches).toEqual([{ agentIds: ["shared", "busy"], terminalIds: [] }]);
    expect(west.batches).toEqual([{ agentIds: ["shared"], terminalIds: [] }]);
    expect(failed.mock.calls).toEqual([[new Error("pending edits")]]);
    expect(store.getPendingArchiveAgentKeys()).toEqual(new Set());
    expect(session("east").agents.get("busy")?.archivedAt).toBeNull();
    expect(session("east").agents.get("shared")?.archivedAt).toEqual(new Date(observedAt));
    expect(session("west").agents.get("shared")?.archivedAt).toEqual(new Date(observedAt));
    const count = changed.mock.calls.length;
    stop();
    store.setAgentArchiveDesired("west", "shared", "active");
    expect(store.isAgentUnarchiving("west", "shared")).toBe(true);
    await store.whenAgentArchiveSettled("west", "shared");
    expect(west.restored).toEqual(["shared"]);
    expect(east.restored).toEqual([]);
    expect(session("west").agents.get("shared")?.archivedAt).toBeNull();
    expect(session("east").agents.get("shared")?.archivedAt).toEqual(new Date(observedAt));
    expect(changed).toHaveBeenCalledTimes(count);
  });

  it("refreshes selected latencies and renegotiates server details without resetting a peer's generation or accepting identity collisions", async () => {
    const store = createStore();
    const east = new LatencyClient("alpha");
    const west = new LatencyClient("beta");
    await addOnlineHost(store, "east", east);
    await addOnlineHost(store, "west", west);
    const peer = session("west").historySyncGeneration;
    const eastGeneration = session("east").historySyncGeneration;
    store.refreshActiveLatencies(["east", "absent"]);
    expect(east.measurements).toEqual([3000]);
    expect(west.measurements).toEqual([]);
    const result = store.getSnapshot("west");
    store.reconcileServerId("east", "west");
    store.reconcileServerId("east", "east");
    store.reconcileServerId("unknown", "ignored");
    expect(store.getSnapshot("west")).toBe(result);
    expect(store.getClient("east")).toBe(east);
    east.emit({ status: "disconnected", reason: "link lost" });
    east.sample.resolve(800);
    await east.sample.promise;
    expect(store.getSnapshot("east")?.probeByConnectionId.get("direct:alpha.offline:6767")).toEqual(
      { status: "pending", latencyMs: null },
    );
    east.heartbeat = 19;
    east.emit({ status: "connected" });
    west.heartbeat = 37;
    store.refreshActiveLatencies();
    expect(store.getSnapshot("east")?.probeByConnectionId.get("direct:alpha.offline:6767")).toEqual(
      { status: "available", latencyMs: 19 },
    );
    expect(store.getSnapshot("west")?.probeByConnectionId.get("direct:beta.offline:6767")).toEqual({
      status: "available",
      latencyMs: 37,
    });
    expect(session("east").historySyncGeneration).toBe(eastGeneration + 1);
    expect(session("west").historySyncGeneration).toBe(peer);
    await store.removeConnection("east", "direct:alpha.offline:6767");
    expect(store.getHosts().map((profile) => profile.serverId)).toEqual(["west"]);
    expect(store.getClient("west")).toBe(west);
    expect(east.closeCalls).toBe(1);
    expect(west.closeCalls).toBe(0);
  });
});
