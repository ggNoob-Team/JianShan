import { describe, expect, it } from "vitest";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { createPluginHosts, type PluginHostsSource } from "./index";

function createHostRuntime() {
  const hosts = [{ serverId: "host-1", label: "Local" }];
  const snapshots = new Map<string, NonNullable<ReturnType<PluginHostsSource["getSnapshot"]>>>();
  const listeners = new Set<() => void>();
  let allUnsubscribed = 0;
  let hostListUnsubscribed = 0;
  const source: PluginHostsSource = {
    getHosts: () => hosts,
    getSnapshot: (serverId) => snapshots.get(serverId) ?? null,
    subscribeAll(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        allUnsubscribed += 1;
      };
    },
    subscribeHostList(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        hostListUnsubscribed += 1;
      };
    },
  };
  const lifetime = new AbortController();
  const runtime = createPluginHosts(source, lifetime.signal);
  return {
    hosts,
    snapshots,
    listeners,
    lifetime,
    runtime,
    publish() {
      for (const listener of listeners) listener();
    },
    get unsubscribeCounts() {
      return { all: allUnsubscribed, hostList: hostListUnsubscribed };
    },
  };
}

function onlineClient(id: string): DaemonClient {
  return new DaemonClient({
    url: `ws://${id}`,
    clientId: "surface70b",
    reconnect: { enabled: false },
  });
}

describe("plugin host runtime lifecycle boundaries", () => {
  it("stops before resolving a host when its installation signal is already aborted", () => {
    const h = createHostRuntime();
    h.lifetime.abort();

    expect(() => h.runtime.getPaseoClient("host-1")).toThrow("Plugin has stopped");
    expect(h.listeners.size).toBe(0);
    expect(h.unsubscribeCounts).toEqual({ all: 1, hostList: 1 });
  });

  it("does not notify a subscriber after the installation is stopped", () => {
    const h = createHostRuntime();
    let updates = 0;
    h.runtime.subscribe(() => {
      updates += 1;
    });
    h.lifetime.abort();
    h.hosts[0]!.label = "Renamed";
    h.publish();

    expect(updates).toBe(0);
    expect(h.runtime.getSnapshot()).toEqual([
      { serverId: "host-1", label: "Local", status: "offline" },
    ]);
    expect(h.unsubscribeCounts).toEqual({ all: 1, hostList: 1 });
  });

  it("invalidates a borrowed client when the host entry disappears", () => {
    const h = createHostRuntime();
    const client = onlineClient("host-1");
    h.snapshots.set("host-1", { connectionStatus: "online", client });
    h.publish();
    const api = h.runtime.getPaseoClient("host-1");

    h.hosts.splice(0, 1);
    h.publish();

    expect(() => h.runtime.getPaseoClient("host-1")).toThrow("Unknown QianDaoLake host: host-1");
    expect(() => api.config.get()).toThrow("Paseo client is released: host-1");
    expect(h.runtime.getSnapshot()).toEqual([]);
    h.lifetime.abort();
  });

  it("disposes only the currently registered API when an older handle is disposed", async () => {
    const h = createHostRuntime();
    const client = onlineClient("host-1");
    h.snapshots.set("host-1", { connectionStatus: "online", client });
    const first = h.runtime.getPaseoClient("host-1");
    await first.dispose();
    const second = h.runtime.getPaseoClient("host-1");

    await first.dispose();
    expect(h.runtime.getPaseoClient("host-1")).toBe(second);
    expect(() => first.config.get()).toThrow("Paseo client is released: host-1");
    await second.dispose();
    h.lifetime.abort();
  });
});
