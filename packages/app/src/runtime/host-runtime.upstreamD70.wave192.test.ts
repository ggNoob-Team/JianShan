import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DaemonClient, type DaemonTransport } from "@getpaseo/client/internal/daemon-client";
import { WSInboundMessageSchema, type SessionInboundMessage } from "@getpaseo/protocol/messages";
import type { revokePushNotifications } from "@/push-notifications";
import { defaultHostAppearance } from "@/hosts/appearance";
import { useSessionStore } from "@/stores/session-store";
import type { HostConnection, HostProfile } from "@/types/host-connection";
import { HostRuntimeStore, type HostRuntimeControllerDeps } from "./host-runtime";

vi.hoisted(async () => {
  const { indexedDB, IDBKeyRange } = await import("fake-indexeddb");
  vi.stubGlobal("indexedDB", indexedDB);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});
const registryKey = "@paseo:daemon-registry";
const tcp = "direct:desktop.invalid:6789";
const socket = "socket:/fixture/desktop";
const pipe = "pipe:fixture";
const via = "via:gateway";
type TransportRole = "probe" | "replacement";
type Arrival = Parameters<DaemonTransport["onMessage"]>[0];
interface ReplyPlan {
  reportId?: string;
  reject?: string;
  waitForHello?: boolean;
  waitForPong?: boolean;
  version?: string;
}

// A physical channel, not a DaemonClient double. A reconnect of an adopted probe
// opens a new channel on that same client; a route change builds a new client.
class MemoryWire implements DaemonTransport {
  private readonly opens = new Set<() => void>();
  private readonly arrivals = new Set<Arrival>();
  private readonly closes = new Set<(event?: unknown) => void>();
  private readonly errors = new Set<(event?: unknown) => void>();
  readonly close = vi.fn<(code?: number, reason?: string) => void>();
  readonly requests: SessionInboundMessage[] = [];
  hellos = 0;
  pings = 0;
  constructor(
    readonly client: DaemonClient,
    readonly hostId: string,
    readonly routeId: string,
    readonly role: TransportRole,
    readonly plan: ReplyPlan,
  ) {
    queueMicrotask(() => {
      for (const open of this.opens) open();
    });
  }
  onOpen(listener: () => void) {
    this.opens.add(listener);
    return () => this.opens.delete(listener);
  }
  onClose(listener: (event?: unknown) => void) {
    this.closes.add(listener);
    return () => this.closes.delete(listener);
  }
  onError(listener: (event?: unknown) => void) {
    this.errors.add(listener);
    return () => this.errors.delete(listener);
  }
  onMessage(listener: Arrival) {
    this.arrivals.add(listener);
    return () => this.arrivals.delete(listener);
  }
  get listenerCount() {
    return this.arrivals.size + this.opens.size + this.errors.size + this.closes.size;
  }
  captureDelivery() {
    const messages = Array.from(this.arrivals);
    const closed = Array.from(this.closes);
    if (messages.length !== 1 || closed.length !== 1) throw new Error("Expected a live transport");
    return {
      message: (data: object) => {
        for (const listener of messages) void listener(JSON.stringify(data), false);
      },
      drop: () => {
        for (const listener of closed) listener({ code: 1006, reason: "old transport" });
      },
    };
  }
  deliver(data: object) {
    for (const listener of this.arrivals) void listener(JSON.stringify(data), false);
  }
  drop(reason = "fixture offline") {
    for (const listener of this.closes) listener({ code: 1006, reason });
  }
  refuse(reason: string) {
    this.deliver({
      type: "hello.rejected",
      reason,
      accepts: [],
      message: "Temporarily unavailable",
    });
    this.drop("refused");
  }
  welcome() {
    this.deliver({
      type: "session",
      message: {
        type: "status",
        payload: {
          status: "server_info",
          serverId: this.plan.reportId ?? this.hostId,
          hostname: this.routeId,
          version: this.plan.version ?? "1.0.0",
          features: { ownedSubscriptions: true, workspaceMultiplicity: true },
        },
      },
    });
  }
  send(frame: Parameters<DaemonTransport["send"]>[0]) {
    if (typeof frame !== "string") throw new Error("Unexpected binary traffic");
    const message = WSInboundMessageSchema.parse(JSON.parse(frame));
    if (message.type === "hello") {
      this.hellos++;
      if (!this.plan.waitForHello)
        queueMicrotask(() => {
          if (this.plan.reject) this.refuse(this.plan.reject);
          else this.welcome();
        });
    } else if (message.type === "ping") {
      this.pings++;
      if (!this.plan.waitForPong) queueMicrotask(() => this.deliver({ type: "pong" }));
    } else if (message.type === "session") this.requests.push(message.message);
  }
}

function route(id: string): HostConnection {
  return { type: "directTcp", id: `direct:${id}.invalid:6789`, endpoint: `${id}.invalid:6789` };
}
function profile(serverId: string, connections: HostConnection[]): HostProfile {
  return {
    serverId,
    label: serverId,
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections,
    preferredConnectionId: connections[0]?.id ?? null,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    clientName: "reader",
  };
}
async function tick(ms = 0) {
  await vi.advanceTimersByTimeAsync(ms);
}
const fixtures = new Set<Network>();
class Network {
  readonly wires: MemoryWire[] = [];
  readonly clients = new Set<DaemonClient>();
  readonly lifecycle: string[] = [];
  readonly values = new Map<string, string>();
  readonly trust = vi.fn<(id: string) => void>();
  readonly revoke = vi.fn<typeof revokePushNotifications>().mockResolvedValue(undefined);
  plan: (hostId: string, routeId: string, role: TransportRole) => ReplyPlan = () => ({});
  private create(hostId: string, routeId: string, role: TransportRole) {
    const client: DaemonClient = new DaemonClient({
      url: "ws://memory.invalid/ws",
      clientId: "fixture-client",
      livenessHeartbeat: false,
      reconnect: { enabled: false, baseDelayMs: 30000, maxDelayMs: 30000 },
      transportFactory: () => {
        const wire = new MemoryWire(
          client,
          hostId,
          routeId,
          role,
          this.plan(hostId, routeId, role),
        );
        this.wires.push(wire);
        return wire;
      },
    });
    this.clients.add(client);
    return client;
  }
  private readonly deps: HostRuntimeControllerDeps = {
    getClientId: async () => "fixture-client",
    createClient: ({ host, connection }) =>
      this.create(host.serverId, connection.id, "replacement"),
    connectToDaemon: async ({ host, connection }) => {
      const client = this.create(host.serverId, connection.id, "probe");
      try {
        await client.connect();
        const info = client.getLastServerInfoMessage();
        if (!info) throw new Error("No server identity in handshake");
        return { client, serverId: info.serverId, hostname: info.hostname ?? null };
      } catch (error) {
        await client.close();
        throw error;
      }
    },
    mountClientHandlers: ({ host, connection }) => {
      const identity = `${host.serverId}/${connection.id}`;
      this.lifecycle.push(`mount:${identity}`);
      return () => {
        this.lifecycle.push(`release:${identity}`);
      };
    },
  };
  readonly store = new HostRuntimeStore({
    deps: this.deps,
    storage: {
      getItem: async (key) => this.values.get(key) ?? null,
      setItem: async (key, value) => {
        this.values.set(key, value);
      },
      removeItem: async (key) => {
        this.values.delete(key);
      },
    },
    onHostTrustReset: this.trust,
    revokePushNotifications: this.revoke,
  });
  constructor() {
    fixtures.add(this);
  }
  async register(id = "desk", name = "desktop") {
    await this.store.upsertDirectConnection({
      serverId: id,
      endpoint: `${name}.invalid:6789`,
      label: id,
    });
    await tick();
    return this.latest(route(name).id);
  }
  async listen(listenAddress: string) {
    await this.store.upsertConnectionFromListen({
      listenAddress,
      serverId: "desk",
      hostname: null,
      prefer: true,
    });
    await tick();
  }
  latest(id: string, role?: TransportRole) {
    const result = this.wires.findLast((w) => w.routeId === id && (!role || w.role === role));
    if (!result) throw new Error(`No ${role ?? "active"} transport for ${id}`);
    return result;
  }
  stored() {
    const value = this.values.get(registryKey);
    if (!value) throw new Error("No host registry persisted");
    const data: unknown = JSON.parse(value);
    return data;
  }
  async dispose() {
    this.store.syncHosts([]);
    this.store.dispose();
    for (const client of this.clients) await client.close();
    await tick();
  }
}
function session(id = "desk") {
  const current = useSessionStore.getState().getSession(id);
  if (!current) throw new Error(`No mounted session for ${id}`);
  return current;
}
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["Date", "performance", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
});
afterEach(async () => {
  for (const fixture of fixtures) await fixture.dispose();
  fixtures.clear();
  vi.useRealTimers();
});
afterAll(() => {
  vi.unstubAllGlobals();
});

describe("host runtime route generations through memory transports", () => {
  it("lets the newer IPC preference win while an older upgrade is waiting for its hello, then rolls back to the surviving route", async () => {
    const net = new Network();
    const { store } = net;
    const initial = await net.register();
    const stale = initial.captureDelivery();
    net.plan = (_id, routeId, role) => ({
      waitForHello: routeId === socket && role === "replacement",
    });
    await net.listen("unix:///fixture/desktop");
    const waiting = net.latest(socket, "replacement");
    expect(waiting.hellos).toBe(1);
    expect(net.latest(socket, "probe").listenerCount).toBe(0);
    expect(store.getClient("desk")).toBe(initial.client);
    expect(initial.close).toHaveBeenCalledTimes(0);
    await net.listen("pipe://fixture");
    const winner = net.latest(pipe, "replacement");
    expect(store.getClient("desk")).toBe(winner.client);
    expect(store.getSnapshot("desk")).toMatchObject({
      clientGeneration: 2,
      connectionEpoch: 2,
      connectionStatus: "online",
      activeConnection: { type: "directPipe", endpoint: "fixture", display: "pipe" },
    });
    expect(initial.listenerCount).toBe(0);
    expect(initial.close).toHaveBeenCalledTimes(1);
    const version = store.getVersion();
    waiting.welcome();
    await tick();
    expect(waiting.close).toHaveBeenCalledTimes(1);
    expect(waiting.listenerCount).toBe(0);
    stale.message({ type: "hello.rejected", reason: "maintenance", accepts: [] });
    stale.drop();
    expect(store.getVersion()).toBe(version);
    expect(session().client).toBe(winner.client);
    expect(net.lifecycle).toEqual([
      `mount:desk/${tcp}`,
      `release:desk/${tcp}`,
      `mount:desk/${pipe}`,
    ]);
    net.plan = () => ({});
    await store.removeConnection("desk", pipe);
    await tick();
    expect(store.getSnapshot("desk")).toMatchObject({
      clientGeneration: 3,
      connectionEpoch: 3,
      activeConnectionId: socket,
      activeConnection: { type: "directSocket", endpoint: "/fixture/desktop", display: "socket" },
    });
    expect(winner.listenerCount).toBe(0);
    expect(store.getHosts()[0].connections.map((item) => item.id)).toEqual([tcp, socket]);
    expect(store.getHosts()[0].preferredConnectionId).toBe(tcp);
    expect(net.stored()).toEqual(store.getHosts());
  });

  it("keeps the online route when the IPC probe succeeds but the replacement rejects, then clears the refusal explicitly", async () => {
    const net = new Network();
    const { store } = net;
    const initial = await net.register();
    net.plan = (_id, routeId, role) =>
      routeId === socket && role === "replacement" ? { reject: "maintenance" } : {};
    await net.listen("unix:///fixture/desktop");
    const rejected = net.latest(socket, "replacement");
    expect(rejected.client.getConnectionState()).toEqual({ status: "disposed" });
    expect(store.getClient("desk")).toBe(initial.client);
    expect(store.getSnapshot("desk")?.probeByConnectionId.get(socket)).toEqual({
      status: "unavailable",
      latencyMs: null,
    });
    expect(store.getSnapshot("desk")).toMatchObject({
      connectionStatus: "online",
      clientGeneration: 1,
      connectionEpoch: 1,
      helloRejection: null,
    });
    await tick(122000);
    expect(net.wires.filter((w) => w.routeId === socket).map((w) => w.role)).toEqual([
      "probe",
      "replacement",
    ]);
    net.plan = () => ({});
    await store.runProbeCycleNow("desk", { clearRefusals: true });
    expect(store.getClient("desk")).toBe(net.latest(socket, "replacement").client);
    expect(initial.close).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot("desk")).toMatchObject({
      connectionStatus: "online",
      activeConnectionId: socket,
      clientGeneration: 2,
      connectionEpoch: 2,
    });
    await store.runProbeCycleNow("desk", { clearRefusals: true });
    expect(store.getSnapshot("desk")?.activeConnectionId).toBe(socket);
    expect(net.latest(tcp).listenerCount).toBe(0);
  });

  it("repairs an unavailable probe when the selected socket reconnects during an alternate ping, then fails over only if it stays down", async () => {
    const net = new Network();
    const { store } = net;
    const first = await net.register();
    const queued = first.captureDelivery();
    const backup = route("backup").id;
    await net.register("desk", "backup");
    expect(store.getClient("desk")).toBe(first.client);
    first.drop();
    net.plan = (_host, routeId) =>
      routeId === backup ? { waitForPong: true } : { version: "2.0.0" };
    const probe = store.runProbeCycleNow("desk", { clearRefusals: true });
    await tick();
    const slow = net.latest(backup);
    expect(slow.pings).toBe(1);
    expect(store.getSnapshot("desk")?.probeByConnectionId.get(tcp)).toEqual({
      status: "unavailable",
      latencyMs: null,
    });
    store.ensureConnectedAll();
    await tick();
    const returned = net.latest(tcp);
    expect(returned.client).toBe(first.client);
    expect(returned).not.toBe(first);
    slow.deliver({ type: "pong" });
    await probe;
    expect(slow.listenerCount).toBe(0);
    expect(store.getSnapshot("desk")?.probeByConnectionId.get(tcp)).toEqual({
      status: "pending",
      latencyMs: null,
    });
    expect(store.getSnapshot("desk")).toMatchObject({
      activeConnectionId: tcp,
      connectionEpoch: 2,
      clientGeneration: 1,
      connectionStatus: "online",
    });
    expect(session().serverInfo?.version).toBe("2.0.0");
    queued.drop();
    expect(first.client.isConnected).toBe(true);
    returned.drop();
    net.plan = () => ({});
    await store.runProbeCycleNow("desk", { clearRefusals: true });
    expect(store.getClient("desk")).toBe(net.latest(backup, "replacement").client);
    expect(store.getSnapshot("desk")).toMatchObject({
      activeConnectionId: backup,
      connectionEpoch: 3,
      clientGeneration: 2,
      connectionStatus: "online",
    });
    expect(returned.listenerCount).toBe(0);
    expect(net.latest(backup, "probe").listenerCount).toBe(0);
    expect(net.lifecycle).toEqual([
      `mount:desk/${tcp}`,
      `release:desk/${tcp}`,
      `mount:desk/${backup}`,
    ]);
  });

  it("refuses a mismatched server, distinguishes consecutive refusal episodes and cancels an obsolete manual retry", async () => {
    const net = new Network();
    const { store } = net;
    net.plan = () => ({ reportId: "another-server" });
    const wrong = await net.register();
    expect(wrong.close).toHaveBeenCalledTimes(1);
    expect(store.getClient("desk")).toBeNull();
    expect(store.getSnapshot("desk")?.probeByConnectionId.get(tcp)).toEqual({
      status: "unavailable",
      latencyMs: null,
    });
    net.plan = () => ({ reject: "maintenance" });
    await store.runProbeCycleNow("desk", { clearRefusals: true });
    expect(store.getSnapshot("desk")).toMatchObject({
      connectionStatus: "error",
      helloRejection: { reason: "maintenance", accepts: [] },
      helloRejectionEpisode: 1,
    });
    await tick(12000);
    expect(net.wires).toHaveLength(2);
    await store.runProbeCycleNow("desk", { clearRefusals: true });
    expect(store.getSnapshot("desk")?.helloRejectionEpisode).toBe(2);
    net.plan = () => ({ waitForHello: true });
    const retry = store.runProbeCycleNow("desk", { clearRefusals: true });
    await tick();
    const late = net.latest(tcp);
    net.plan = () => ({ version: "3.0.0" });
    await store.runProbeCycleNow("desk", { clearRefusals: true });
    const live = net.latest(tcp);
    late.welcome();
    await retry;
    expect(late.listenerCount).toBe(0);
    expect(late.pings).toBe(0);
    expect(store.getClient("desk")).toBe(live.client);
    expect(store.getSnapshot("desk")).toMatchObject({
      connectionStatus: "online",
      helloRejection: null,
      helloRejectionEpisode: 2,
      clientGeneration: 1,
    });
    expect(session().serverInfo?.version).toBe("3.0.0");
  });

  it("wakes only the route through the returning gateway and stops trying a refused child until it is manually rearmed", async () => {
    const net = new Network();
    const { store } = net;
    const routeThroughGateway: HostConnection = {
      type: "routed",
      id: via,
      originServerId: "gateway",
    };
    net.values.set(
      registryKey,
      JSON.stringify([profile("child", [routeThroughGateway]), profile("peer", [route("peer")])]),
    );
    net.values.set("@paseo:e2e", "offline");
    await store.boot();
    await tick();
    const child = net.latest(via);
    const peer = net.latest(route("peer").id);
    expect(store.getSnapshot("child")?.activeConnection).toEqual({
      type: "routed",
      endpoint: "gateway",
      display: "via gateway",
    });
    child.drop();
    await tick();
    const gateway = await net.register("gateway", "origin");
    const second = net.latest(via);
    expect(second).not.toBe(child);
    expect(second.client).toBe(child.client);
    expect(store.getSnapshot("child")).toMatchObject({
      clientGeneration: 1,
      connectionEpoch: 2,
      connectionStatus: "online",
    });
    expect(peer.hellos).toBe(1);
    second.refuse("maintenance");
    await tick();
    expect(store.getSnapshot("child")).toMatchObject({
      connectionStatus: "error",
      helloRejectionEpisode: 1,
      client: null,
    });
    gateway.drop();
    store.ensureConnectedAll();
    await tick();
    expect(net.wires.filter((w) => w.hostId === "child")).toHaveLength(2);
    await store.runProbeCycleNow("child", { clearRefusals: true });
    expect(store.getSnapshot("child")).toMatchObject({
      activeConnectionId: via,
      connectionEpoch: 3,
      clientGeneration: 2,
      helloRejection: null,
    });
    expect(store.getClient("peer")).toBe(peer.client);
    expect(session("peer").historySyncGeneration).toBe(1);
  });

  it("automatically rekeys a placeholder on the first probe and closes its obsolete channel before a same-id registration returns", async () => {
    const net = new Network();
    const { store } = net;
    const initialId = "local:pending";
    net.plan = (id) => (id === initialId ? { reportId: "learned" } : {});
    const oldListener = vi.fn();
    const learnedListener = vi.fn();
    store.subscribe(initialId, oldListener);
    const stop = store.subscribe("learned", learnedListener);
    const original = await net.register(initialId, "pending");
    const late = original.captureDelivery();
    expect(store.getHosts().map((item) => item.serverId)).toEqual(["learned"]);
    expect(store.getSnapshot(initialId)).toBeNull();
    expect(session("learned").client).toBe(original.client);
    expect(useSessionStore.getState().getSession(initialId)).toBeUndefined();
    expect(net.stored()).toEqual(store.getHosts());
    oldListener.mockClear();
    learnedListener.mockClear();
    original.drop();
    expect(oldListener).toHaveBeenCalledTimes(1);
    expect(learnedListener).toHaveBeenCalledTimes(1);
    stop();
    await store.removeHost("learned");
    await tick();
    expect(original.listenerCount).toBe(0);
    expect(net.stored()).toEqual([]);
    const replacement = await net.register("learned", "pending");
    const version = store.getVersion();
    late.message({
      type: "session",
      message: {
        type: "status",
        payload: {
          status: "server_info",
          serverId: "learned",
          hostname: "stale",
          version: "0.0.1",
        },
      },
    });
    late.drop();
    expect(store.getVersion()).toBe(version);
    expect(store.getClient("learned")).toBe(replacement.client);
    expect(session("learned").serverInfo?.hostname).toBe("direct:pending.invalid:6789");
    expect(learnedListener).toHaveBeenCalledTimes(1);
  });

  it("keeps peer foreground probes isolated and retains the last route until revocation succeeds", async () => {
    const net = new Network();
    const { store } = net;
    const desk = await net.register();
    await tick(10);
    const peer = await net.register("peer", "peer");
    expect(store.getEarliestOnlineHostServerId()).toBe("desk");
    const deskUpdates = vi.fn();
    const all = vi.fn();
    const unsubscribe = store.subscribe("desk", deskUpdates);
    const stop = store.subscribeAll(all);
    store.setAppVisible(false);
    store.setAppVisible(true);
    await tick();
    expect([desk.pings, peer.pings]).toEqual([2, 2]);
    peer.drop();
    expect(deskUpdates).toHaveBeenCalledTimes(0);
    expect(all).toHaveBeenCalledTimes(1);
    store.ensureConnectedAll();
    await tick();
    expect(store.getSnapshot("peer")).toMatchObject({ connectionEpoch: 2, clientGeneration: 1 });
    expect(session("desk").historySyncGeneration).toBe(1);
    stop();
    unsubscribe();
    await store.renameHost("desk", "Build desk");
    await store.setHostColor("desk", "blue");
    await store.setHostIcon("desk", "terminal");
    await store.setHostBadgeDisplay("desk", "icon");
    await expect(
      store.setHostClientIdentity("desk", { clientName: "  ", role: "member" }),
    ).rejects.toThrow("Client role name is required");
    await store.setHostClientIdentity("desk", { clientName: "  Editor  ", role: "member" });
    await tick();
    const edited = net.latest(tcp, "replacement");
    expect(edited.client).toBe(store.getClient("desk"));
    expect(desk.listenerCount).toBe(0);
    expect(store.getHosts()[0]).toMatchObject({
      clientName: "Editor",
      role: "member",
      label: "Build desk",
      appearance: { color: "blue", icon: "terminal", badgeDisplay: "icon" },
    });
    const saved = net.stored();
    net.revoke.mockRejectedValueOnce(new Error("revocation interrupted"));
    await expect(store.removeConnection("desk", tcp)).rejects.toThrow("revocation interrupted");
    expect(net.trust).toHaveBeenCalledTimes(0);
    expect(net.stored()).toEqual(saved);
    expect(session().client).toBe(edited.client);
    expect(edited.listenerCount).toBe(4);
    await store.removeConnection("desk", tcp);
    await tick();
    expect(net.revoke.mock.calls).toEqual([
      [{ serverId: "desk", client: edited.client }],
      [{ serverId: "desk", client: edited.client }],
    ]);
    expect(net.trust.mock.calls).toEqual([["desk"]]);
    expect(edited.listenerCount).toBe(0);
    expect(store.getSnapshot("desk")).toBeNull();
    expect(useSessionStore.getState().getSession("desk")).toBeUndefined();
    expect(net.stored()).toEqual([store.getHosts()[0]]);
    expect(store.getEarliestOnlineHostServerId()).toBe("peer");
    expect(store.getClient("peer")).toBe(peer.client);
    expect(deskUpdates).toHaveBeenCalledTimes(0);
  });
});
