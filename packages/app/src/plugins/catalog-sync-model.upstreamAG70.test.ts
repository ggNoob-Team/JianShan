import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { afterEach, expect, it, vi } from "vitest";
import type { PluginRegistry } from "./registry";
import { syncPluginCatalog } from "./catalog-sync-model";

type Catalog = Awaited<ReturnType<DaemonClient["getPluginCatalog"]>>;
type CatalogEntry = Catalog[number];
type Observation = ReturnType<DaemonClient["observeEvents"]>;
type Observer = Parameters<Observation["subscribe"]>[0];
type InstallOptions = Parameters<PluginRegistry["installCatalog"]>[2];

const audio = { play: async () => 0 };
let sequence = 0;

function entry(id: string): CatalogEntry {
  return {
    id,
    requirements: { paseo: ">=0.0.0" },
    clientBundle: `(function() { return { default: function() { return function() {}; } }; })`,
  };
}

class MemoryCatalogClient extends DaemonClient {
  catalog: Catalog = [];
  responses: Array<Catalog | Error | Promise<Catalog>> = [];
  fetches = 0;
  releases = 0;
  private readonly observers = new Set<Observer>();

  constructor() {
    super({ url: "ws://catalog-sync-upstream-ag.test", clientId: `catalog-sync-ag-${++sequence}` });
  }

  override async getPluginCatalog(): Promise<Catalog> {
    this.fetches += 1;
    const next = this.responses.shift() ?? this.catalog;
    if (next instanceof Error) throw next;
    return next;
  }

  override observeEvents(_events: Parameters<DaemonClient["observeEvents"]>[0]): Observation {
    const subscribers = new Set<Observer>();
    return {
      subscriptionId: "catalog-sync-ag",
      ready: Promise.resolve({ requestId: "catalog-sync-ag", subscriptionId: "catalog-sync-ag" }),
      subscribe: (observer) => {
        subscribers.add(observer);
        this.observers.add(observer);
        observer.snapshot({ requestId: "catalog-sync-ag", subscriptionId: "catalog-sync-ag" });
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

  emitCatalogChanged(pluginId?: string): void {
    const message: Extract<SessionOutboundMessage, { type: "status" }> = {
      type: "status",
      payload: { status: "plugin_catalog_changed", ...(pluginId ? { pluginId } : {}) },
    };
    for (const observer of this.observers) observer.update(message);
  }
}

class MemoryCatalogRegistry {
  private readonly catalogs = new Map<string, Catalog>();
  private readonly statuses = new Map<string, "loading" | "ready" | "error">();
  readonly installCalls: Array<{ serverId: string; ids: string[]; replacePluginId?: string }> = [];
  readonly removedHosts: string[] = [];
  readonly prunedHosts: string[] = [];

  installCatalog(serverId: string, catalog: Catalog, options: InstallOptions): boolean {
    this.catalogs.set(serverId, catalog);
    this.installCalls.push({
      serverId,
      ids: catalog.map((item) => item.id),
      ...(options.replacePluginId ? { replacePluginId: options.replacePluginId } : {}),
    });
    return false;
  }

  getSnapshot(): [] {
    return [];
  }

  removeHost(serverId: string): void {
    this.catalogs.delete(serverId);
    this.removedHosts.push(serverId);
  }

  setCatalogStatus(serverId: string, status: "loading" | "ready" | "error"): void {
    this.statuses.set(serverId, status);
  }

  getCatalogStatus(serverId: string): "loading" | "ready" | "error" {
    return this.statuses.get(serverId) ?? "loading";
  }

  pruneDisallowed(serverId: string): void {
    this.prunedHosts.push(serverId);
  }

  installedIds(serverId: string): string[] {
    return this.catalogs.get(serverId)?.map((item) => item.id) ?? [];
  }
}

function createApprovals(onCleared: (serverId: string) => void) {
  const listeners = new Set<() => void>();
  return {
    load: async () => {},
    reconcileHostPlugins: () => {},
    clearHostPending: onCleared,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit() {
      for (const listener of listeners) listener();
    },
  };
}

function sync(
  client: MemoryCatalogClient,
  registry: MemoryCatalogRegistry,
  options: Partial<Parameters<typeof syncPluginCatalog>[0]> = {},
) {
  return syncPluginCatalog({
    serverId: "host-ag",
    client,
    audio,
    connected: true,
    supported: true,
    registry,
    ...options,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

it("installs an initial catalog in the directory order and settles the host status", async () => {
  const client = new MemoryCatalogClient();
  const registry = new MemoryCatalogRegistry();
  client.catalog = [entry("beta"), entry("alpha")];

  const stop = sync(client, registry);
  await expect.poll(() => registry.installedIds("host-ag")).toEqual(["beta", "alpha"]);

  expect(client.fetches).toBe(1);
  expect(registry.getCatalogStatus("host-ag")).toBe("ready");
  expect(registry.installCalls).toEqual([{ serverId: "host-ag", ids: ["beta", "alpha"] }]);
  stop();
  expect(client.releases).toBe(1);
});

it("replaces missing catalog entries without duplicating retained entries or changing order", async () => {
  const client = new MemoryCatalogClient();
  const registry = new MemoryCatalogRegistry();
  client.catalog = [entry("alpha"), entry("beta")];
  const changed: string[] = [];
  const stop = sync(client, registry, { onCatalogChanged: () => changed.push("changed") });
  await expect.poll(() => registry.installedIds("host-ag")).toEqual(["alpha", "beta"]);

  client.catalog = [entry("beta"), entry("gamma")];
  client.emitCatalogChanged("gamma");
  await expect.poll(() => registry.installedIds("host-ag")).toEqual(["beta", "gamma"]);

  client.emitCatalogChanged("gamma");
  await expect.poll(() => client.fetches).toBe(3);
  expect(registry.installedIds("host-ag")).toEqual(["beta", "gamma"]);
  expect(registry.installCalls.map((call) => call.ids)).toEqual([
    ["alpha", "beta"],
    ["beta", "gamma"],
    ["beta", "gamma"],
  ]);
  expect(changed).toEqual(["changed", "changed"]);
  stop();
});

it("clears a disabled host and marks a failed catalog load as an error without retaining entries", async () => {
  const disabledClient = new MemoryCatalogClient();
  const disabledRegistry = new MemoryCatalogRegistry();
  disabledRegistry.installCatalog("host-ag", [entry("stale")], {
    audio,
    client: disabledClient,
  });
  let clearedHost = "";
  const disabledApprovals = createApprovals((serverId) => {
    clearedHost = serverId;
  });

  sync(disabledClient, disabledRegistry, {
    supported: false,
    approvals: disabledApprovals,
  });

  expect(clearedHost).toBe("host-ag");
  expect(disabledRegistry.removedHosts).toEqual(["host-ag"]);
  expect(disabledRegistry.installedIds("host-ag")).toEqual([]);
  expect(disabledRegistry.getCatalogStatus("host-ag")).toBe("ready");

  const failedClient = new MemoryCatalogClient();
  const failedRegistry = new MemoryCatalogRegistry();
  failedClient.responses = [new Error("catalog unavailable")];
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  const stop = sync(failedClient, failedRegistry);
  await expect.poll(() => failedRegistry.getCatalogStatus("host-ag")).toBe("error");

  expect(failedRegistry.installedIds("host-ag")).toEqual([]);
  expect(warning).toHaveBeenCalledWith(
    "[Plugins] Failed to load catalog for host-ag",
    expect.any(Error),
  );
  stop();
});

it("serializes catalog refreshes so queued snapshots install in arrival order", async () => {
  const client = new MemoryCatalogClient();
  const registry = new MemoryCatalogRegistry();
  const first = Promise.withResolvers<Catalog>();
  const second = Promise.withResolvers<Catalog>();
  const third = Promise.withResolvers<Catalog>();
  client.responses = [first.promise, second.promise, third.promise];
  const stop = sync(client, registry);

  client.emitCatalogChanged("second");
  client.emitCatalogChanged("third");
  first.resolve([entry("first")]);
  await expect.poll(() => registry.installedIds("host-ag")).toEqual(["first"]);

  second.resolve([entry("second")]);
  await expect.poll(() => registry.installedIds("host-ag")).toEqual(["second"]);

  third.resolve([entry("third")]);
  await expect.poll(() => registry.installedIds("host-ag")).toEqual(["third"]);

  expect(registry.installCalls.map((call) => call.ids)).toEqual([["first"], ["second"], ["third"]]);
  stop();
});

it("keeps offline installs and prunes only when local approval changes", () => {
  const client = new MemoryCatalogClient();
  const registry = new MemoryCatalogRegistry();
  const approvals = createApprovals(() => {});
  const stop = sync(client, registry, { connected: false, approvals });

  approvals.emit();

  expect(registry.removedHosts).toEqual([]);
  expect(registry.prunedHosts).toEqual(["host-ag"]);
  expect(client.fetches).toBe(0);
  stop();
});
