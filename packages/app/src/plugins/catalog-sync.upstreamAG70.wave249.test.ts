import appPackage from "../../package.json";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type { HostRuntimeSnapshot } from "@/runtime/host-runtime";
import type { DaemonServerInfo } from "@/stores/session-store";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { startPluginCatalogSync } from "./catalog-sync";

vi.hoisted(async () => {
  const { indexedDB, IDBKeyRange } = await import("fake-indexeddb");
  vi.stubGlobal("indexedDB", indexedDB);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});

afterAll(() => vi.unstubAllGlobals());

type Catalog = Awaited<ReturnType<DaemonClient["getPluginCatalog"]>>;
type Observer = Parameters<ReturnType<DaemonClient["observeEvents"]>["subscribe"]>[0];

class MemoryClient extends DaemonClient {
  catalog: Catalog = [];
  fetches = 0;
  releases = 0;
  private readonly observers = new Set<Observer>();
  constructor(id: string) {
    super({ url: "ws://catalog-sync-wave249.test", clientId: id, reconnect: { enabled: false } });
  }
  override async getPluginCatalog(): Promise<Catalog> {
    this.fetches += 1;
    return this.catalog;
  }
  override observeEvents(): ReturnType<DaemonClient["observeEvents"]> {
    const subscribers = new Set<Observer>();
    return {
      subscriptionId: "catalog",
      ready: Promise.resolve({ requestId: "catalog", subscriptionId: "catalog" }),
      subscribe: (observer) => {
        subscribers.add(observer);
        this.observers.add(observer);
        observer.snapshot({ requestId: "catalog", subscriptionId: "catalog" });
        return () => {
          subscribers.delete(observer);
          this.observers.delete(observer);
        };
      },
      release: async () => {
        this.releases += 1;
        for (const observer of subscribers) this.observers.delete(observer);
        subscribers.clear();
      },
    };
  }
  emit(): void {
    const message: Extract<SessionOutboundMessage, { type: "status" }> = {
      type: "status",
      payload: { status: "plugin_catalog_changed" },
    };
    for (const observer of this.observers) observer.update(message);
  }
}

class Hosts {
  ids: string[] = [];
  clients = new Map<string, DaemonClient | null>();
  connected = new Map<string, boolean>();
  listeners = new Set<() => void>();
  getHosts = () => this.ids.map((serverId) => ({ serverId }));
  subscribeHostList = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  subscribeAll = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  getClient = (serverId: string) => this.clients.get(serverId) ?? null;
  getSnapshot = (serverId: string): HostRuntimeSnapshot => ({
    serverId,
    activeConnectionId: "memory-connection",
    activeConnection: null,
    connectionStatus: this.connected.get(serverId) ? "online" : "offline",
    client: this.clients.get(serverId) ?? null,
    lastError: null,
    lastOnlineAt: null,
    agentDirectoryStatus: "ready",
    agentDirectoryError: null,
    hasEverLoadedAgentDirectory: true,
    hasEverSettledConnection: true,
    probeByConnectionId: new Map(),
    clientGeneration: 1,
    connectionEpoch: 1,
  });
  set(serverId: string, client: DaemonClient | null, connected: boolean): void {
    if (!this.ids.includes(serverId)) this.ids.push(serverId);
    this.clients.set(serverId, client);
    this.connected.set(serverId, connected);
    for (const listener of this.listeners) listener();
  }
  remove(serverId: string): void {
    this.ids = this.ids.filter((id) => id !== serverId);
    this.clients.delete(serverId);
    for (const listener of this.listeners) listener();
  }
}

class Features {
  values = new Map<string, DaemonServerInfo>();
  listeners = new Set<() => void>();
  get = (serverId: string) => this.values.get(serverId) ?? null;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  set(serverId: string, enabled: boolean): void {
    this.values.set(serverId, {
      serverId,
      hostname: serverId,
      version: appPackage.version,
      features: { plugins: enabled },
    });
    for (const listener of this.listeners) listener();
  }
}

class Registry {
  entries = new Map<string, Catalog>();
  statuses = new Map<string, "loading" | "ready" | "error">();
  removed: string[] = [];
  getSnapshot = () => [];
  installCatalog = (serverId: string, nextCatalog: Catalog): boolean => {
    this.entries.set(serverId, nextCatalog);
    return false;
  };
  removeHost = (serverId: string) => {
    this.entries.delete(serverId);
    this.removed.push(serverId);
  };
  setCatalogStatus = (serverId: string, status: "loading" | "ready" | "error") => {
    this.statuses.set(serverId, status);
  };
  getCatalogStatus = (serverId: string) => this.statuses.get(serverId) ?? "loading";
  pruneDisallowed = vi.fn();
}

function catalog(id: string): Catalog {
  return [{ id, requirements: { paseo: `>=${appPackage.version}` }, clientBundle: "bundle" }];
}

afterEach(() => {
  vi.restoreAllMocks();
});

it("subscribes multiple hosts independently and releases both observations on stop", async () => {
  const hosts = new Hosts();
  const features = new Features();
  const registry = new Registry();
  const a = new MemoryClient("a");
  const b = new MemoryClient("b");
  a.catalog = catalog("alpha");
  b.catalog = catalog("beta");
  hosts.set("host-a", a, true);
  hosts.set("host-b", b, true);
  features.set("host-a", true);
  features.set("host-b", true);
  const stop = startPluginCatalogSync({
    hosts,
    features,
    audio: { play: async () => 0 },
    registry,
    onCatalogChanged: vi.fn(),
  });
  await vi.waitFor(() => expect(registry.entries.size).toBe(2));
  expect([...registry.entries.keys()]).toEqual(["host-a", "host-b"]);
  stop();
  await vi.waitFor(() => expect(a.releases + b.releases).toBe(2));
});

it("pauses a disconnected client and resumes the same host without removing its catalog", async () => {
  const hosts = new Hosts();
  const features = new Features();
  const registry = new Registry();
  const client = new MemoryClient("resume");
  client.catalog = catalog("alpha");
  hosts.set("host-a", client, true);
  features.set("host-a", true);
  const stop = startPluginCatalogSync({
    hosts,
    features,
    audio: { play: async () => 0 },
    registry,
    onCatalogChanged: vi.fn(),
  });
  await vi.waitFor(() => expect(registry.entries.has("host-a")).toBe(true));
  hosts.set("host-a", null, false);
  expect(registry.removed).toEqual([]);
  hosts.set("host-a", client, true);
  await vi.waitFor(() => expect(client.fetches).toBe(2));
  expect(registry.entries.has("host-a")).toBe(true);
  stop();
});

it("removes unsupported hosts and ignores updates after global stop", async () => {
  const hosts = new Hosts();
  const features = new Features();
  const registry = new Registry();
  const client = new MemoryClient("stop");
  client.catalog = catalog("alpha");
  hosts.set("host-a", client, true);
  features.set("host-a", true);
  const stop = startPluginCatalogSync({
    hosts,
    features,
    audio: { play: async () => 0 },
    registry,
    onCatalogChanged: vi.fn(),
  });
  await vi.waitFor(() => expect(registry.entries.has("host-a")).toBe(true));
  features.set("host-a", false);
  expect(registry.removed).toEqual(["host-a"]);
  const fetches = client.fetches;
  stop();
  client.emit();
  await Promise.resolve();
  expect(client.fetches).toBe(fetches);
});
