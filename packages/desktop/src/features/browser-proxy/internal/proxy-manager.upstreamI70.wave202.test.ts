import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getBrowserPartition } from "../../browser-partition.js";
import type { BrowserProxySessionLike } from "./proxy-manager.js";
import type { TunnelWireConnection } from "./tunnel-transport.js";

class MemoryServer {
  public readonly port = 47000;
  private errorListener: ((error: Error) => void) | null = null;
  public once(event: "error", listener: (error: Error) => void): this {
    if (event === "error") this.errorListener = listener;
    return this;
  }
  public off(event: "error", listener: (error: Error) => void): this {
    if (event === "error" && this.errorListener === listener) this.errorListener = null;
    return this;
  }
  public listen(_port: number, _host: string, callback: () => void): this {
    callback();
    return this;
  }
  public address(): { port: number } {
    return { port: this.port };
  }
  public on(): this {
    return this;
  }
  public close(callback?: () => void): void {
    callback?.();
  }
}

const netMock = vi.hoisted(() => ({
  createServer: vi.fn(() => new MemoryServer()),
}));
vi.doMock("node:net", () => ({ default: netMock, createServer: netMock.createServer }));

let createBrowserProxyManager: typeof import("./proxy-manager.js").createBrowserProxyManager;

beforeAll(async () => {
  ({ createBrowserProxyManager } = await import("./proxy-manager.js"));
});

class MemorySession implements BrowserProxySessionLike {
  public readonly proxyConfigs: Array<{ proxyRules: string; proxyBypassRules: string }> = [];
  public closedConnections = 0;
  public resolveResult = "SOCKS5 127.0.0.1:47000";
  public async setProxy(config: {
    mode: "fixed_servers";
    proxyRules: string;
    proxyBypassRules: string;
  }): Promise<void> {
    this.proxyConfigs.push({
      proxyRules: config.proxyRules,
      proxyBypassRules: config.proxyBypassRules,
    });
  }
  public async closeAllConnections(): Promise<void> {
    this.closedConnections += 1;
  }
  public async resolveProxy(): Promise<string> {
    return this.resolveResult;
  }
}

function wire(): TunnelWireConnection {
  const closeListeners = new Set<(error?: Error) => void>();
  return {
    ready: {
      maxFramePayloadBytes: 1024,
      initialStreamWindowBytes: 4096,
      initialConnectionWindowBytes: 8192,
    },
    sendBinary: async () => {},
    onBinary: () => () => {},
    onClose: (listener) => {
      closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    close: () => {
      for (const listener of closeListeners) listener();
    },
  };
}

describe("proxy manager wave202 lifecycle", () => {
  beforeEach(() => {
    netMock.createServer.mockClear();
  });

  it("shares one virtual route across profiles and releases only the selected profile", async () => {
    const sessions = new Map<string, MemorySession>();
    const manager = createBrowserProxyManager({
      requestTicket: async () => "ticket-1",
      openTunnelWire: async () => wire(),
      getSessionForPartition: (partition) => {
        const existing = sessions.get(partition) ?? new MemorySession();
        sessions.set(partition, existing);
        return existing;
      },
      verifySocketOwner: async () => true,
    });

    const first = await manager.ensureHostProxy({
      serverId: "server-a",
      target: "http://host.test:6767",
      profileSlug: "default",
    });
    const second = await manager.ensureHostProxy({
      serverId: "server-a",
      target: "http://host.test:6767",
      profileSlug: "work",
    });

    const workPartition = getBrowserPartition({ kind: "host", serverId: "server-a" }, "work");
    expect(first.status).toBe("ready");
    expect(second).toEqual({
      serverId: "server-a",
      profilePartitions: {
        default: getBrowserPartition({ kind: "host", serverId: "server-a" }, "default"),
        work: workPartition,
      },
      status: "ready",
      error: null,
      socksPort: 47000,
    });
    expect(manager.isAllowedHostPartition(workPartition)).toBe(true);
    expect(manager.isProxiedSession(sessions.get(workPartition)!)).toBe(true);

    manager.releaseProfile("work");
    expect(manager.isAllowedHostPartition(workPartition)).toBe(false);
    expect(manager.isProxiedSession(sessions.get(workPartition)!)).toBe(false);
    expect(manager.getHostProxyStatus("server-a")?.profilePartitions).toEqual({
      default: getBrowserPartition({ kind: "host", serverId: "server-a" }, "default"),
    });
    await manager.disposeAll();
  });

  it("fails closed on proxy verification, then recovers on a forced retry", async () => {
    const session = new MemorySession();
    session.resolveResult = "DIRECT";
    const manager = createBrowserProxyManager({
      requestTicket: async () => "ticket-2",
      openTunnelWire: async () => wire(),
      getSessionForPartition: () => session,
      verifySocketOwner: async () => true,
    });

    const failed = await manager.ensureHostProxy({
      serverId: "server-b",
      target: "http://host.test:6767",
      profileSlug: "default",
    });
    expect(failed.status).toBe("error");
    expect(failed.socksPort).toBe(null);
    expect(failed.error).toContain("resolveProxy verification failed");
    const defaultPartition = getBrowserPartition({ kind: "host", serverId: "server-b" }, "default");
    expect(manager.listKnownPartitions()).toEqual([defaultPartition]);
    expect(manager.isAllowedHostPartition(defaultPartition)).toBe(false);

    session.resolveResult = "SOCKS5 127.0.0.1:47000";
    const recovered = await manager.ensureHostProxy({
      serverId: "server-b",
      target: "http://host.test:6767",
      profileSlug: "default",
      forceReconnect: true,
    });
    expect(recovered.status).toBe("ready");
    expect(recovered.socksPort).toBe(47000);
    expect(recovered.profilePartitions.default).toBe(
      getBrowserPartition({ kind: "host", serverId: "server-b" }, "default"),
    );
    await manager.releaseHostProxy("server-b");
    expect(manager.getHostProxyStatus("server-b")).toBeNull();
  });

  it("changes target without affecting an unrelated server entry", async () => {
    const tickets: string[] = [];
    const manager = createBrowserProxyManager({
      requestTicket: async (serverId) => {
        tickets.push(serverId);
        return `ticket-${serverId}`;
      },
      openTunnelWire: async () => wire(),
      getSessionForPartition: () => new MemorySession(),
      verifySocketOwner: async () => true,
    });
    await manager.ensureHostProxy({ serverId: "server-a", target: "http://a.test:1" });
    await manager.ensureHostProxy({ serverId: "server-b", target: "http://b.test:2" });
    manager.updateHostProxyTarget({ serverId: "server-a", target: "http://a-new.test:3" });

    expect(manager.getHostProxyStatus("server-b")?.status).toBe("ready");
    expect(tickets).toEqual(["server-a", "server-b"]);
    await manager.disposeAll();
    expect(manager.getHostProxyStatus("server-a")).toBeNull();
    expect(manager.getHostProxyStatus("server-b")).toBeNull();
  });
});
