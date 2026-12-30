import { createServer as createHttpServer } from "node:http";
import type { NetworkInterfaceInfo } from "node:os";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createDaemonListeners,
  createExtraListeners,
  formatHostForHttpUrl,
  formatListenTarget,
  getMainListenAddress,
  inspectTailscaleNetwork,
  parseListenString,
  splitListen,
} from "./listeners.js";

const { MemoryNetServer, createNetServer, isIPv4 } = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void;
  interface RegisteredListener {
    callback: Listener;
    once: boolean;
  }

  class MemorySocket {
    readonly listeners = new Map<string, RegisteredListener[]>();
    destroyCalls = 0;

    once(event: string, callback: Listener): this {
      const listeners = this.listeners.get(event) ?? [];
      listeners.push({ callback, once: true });
      this.listeners.set(event, listeners);
      return this;
    }

    destroy(): void {
      this.destroyCalls += 1;
      const listeners = this.listeners.get("close") ?? [];
      this.listeners.set(
        "close",
        listeners.filter((listener) => !listener.once),
      );
      for (const listener of listeners) listener.callback();
    }
  }

  class MemoryNetServerImpl {
    static readonly instances: MemoryNetServerImpl[] = [];
    static failNextListen = false;

    readonly listeners = new Map<string, RegisteredListener[]>();
    readonly sockets = new Set<MemorySocket>();
    readonly connectionHandler: (socket: MemorySocket) => void;
    readonly listenCalls: Array<{ port: number; host: string }> = [];
    listening = false;
    closeCalls = 0;

    constructor(connectionHandler: (socket: MemorySocket) => void) {
      this.connectionHandler = connectionHandler;
      MemoryNetServer.instances.push(this);
    }

    static reset(): void {
      MemoryNetServer.instances.length = 0;
      MemoryNetServerImpl.failNextListen = false;
    }

    on(event: string, callback: Listener): this {
      const listeners = this.listeners.get(event) ?? [];
      listeners.push({ callback, once: false });
      this.listeners.set(event, listeners);
      return this;
    }

    once(event: string, callback: Listener): this {
      const listeners = this.listeners.get(event) ?? [];
      listeners.push({ callback, once: true });
      this.listeners.set(event, listeners);
      return this;
    }

    off(event: string, callback: Listener): this {
      const listeners = this.listeners.get(event) ?? [];
      this.listeners.set(
        event,
        listeners.filter((listener) => listener.callback !== callback),
      );
      return this;
    }

    emit(event: string, ...args: unknown[]): void {
      const listeners = this.listeners.get(event) ?? [];
      this.listeners.set(
        event,
        listeners.filter((listener) => !listener.once),
      );
      for (const listener of listeners) listener.callback(...args);
    }

    listen(port: number, host: string): this {
      this.listenCalls.push({ port, host });
      queueMicrotask(() => {
        if (MemoryNetServerImpl.failNextListen) {
          MemoryNetServerImpl.failNextListen = false;
          this.emit("error", new Error("address already in use"));
          return;
        }
        this.listening = true;
        this.emit("listening");
      });
      return this;
    }

    close(callback?: (error?: Error) => void): this {
      this.closeCalls += 1;
      this.listening = false;
      queueMicrotask(() => {
        this.emit("close");
        callback?.();
      });
      return this;
    }

    connect(socket = new MemorySocket()): MemorySocket {
      this.sockets.add(socket);
      this.connectionHandler(socket);
      return socket;
    }
  }

  return {
    MemoryNetServer: MemoryNetServerImpl,
    createNetServer: vi.fn(
      (connectionHandler: (socket: MemorySocket) => void) =>
        new MemoryNetServerImpl(connectionHandler),
    ),
    isIPv4: vi.fn((address: string) => /^(?:\d{1,3}\.){3}\d{1,3}$/.test(address)),
  };
});

vi.mock("node:net", () => ({
  createServer: createNetServer,
  isIPv4,
}));

function httpServer() {
  return createHttpServer();
}

function ipv4(address: string): NetworkInterfaceInfo {
  return {
    address,
    family: "IPv4",
    netmask: "255.255.255.0",
    cidr: `${address}/24`,
    mac: "00:00:00:00:00:00",
    internal: false,
  };
}

function ipv6(address: string): NetworkInterfaceInfo {
  return {
    address,
    family: "IPv6",
    netmask: "ffff:ffff:ffff:ffff::",
    cidr: null,
    mac: "00:00:00:00:00:00",
    internal: false,
    scopeid: 0,
  };
}

describe("listener configuration and lifecycle", () => {
  beforeEach(() => {
    MemoryNetServer.reset();
    createNetServer.mockClear();
  });

  it("normalizes public listener targets and preserves socket and pipe boundaries", () => {
    expect(formatHostForHttpUrl("127.0.0.1")).toBe("127.0.0.1");
    expect(formatHostForHttpUrl("::1")).toBe("[::1]");
    expect(formatHostForHttpUrl("[::1]")).toBe("[::1]");

    expect(parseListenString(" 6767 ")).toEqual({
      type: "tcp",
      host: "127.0.0.1",
      port: 6767,
    });
    expect(parseListenString("example.test:6767")).toEqual({
      type: "tcp",
      host: "example.test",
      port: 6767,
    });
    expect(parseListenString("[::1]:6767")).toEqual({ type: "tcp", host: "::1", port: 6767 });
    expect(parseListenString("unix:///tmp/paseo.sock")).toEqual({
      type: "socket",
      path: "/tmp/paseo.sock",
    });
    expect(parseListenString("/tmp/paseo.sock")).toEqual({
      type: "socket",
      path: "/tmp/paseo.sock",
    });
    expect(parseListenString(String.raw`\\.\pipe\paseo`)).toEqual({
      type: "pipe",
      path: String.raw`\\.\pipe\paseo`,
    });
    expect(parseListenString("pipe://paseo")).toEqual({ type: "pipe", path: "paseo" });

    expect(formatListenTarget({ type: "tcp", host: "::1", port: 6767 })).toBe("[::1]:6767");
    expect(formatListenTarget({ type: "socket", path: "/tmp/paseo.sock" })).toBe("/tmp/paseo.sock");
    expect(formatListenTarget(null)).toBeNull();
    expect(splitListen(" 127.0.0.1:6767, 100.100.100.100:6767,100.100.100.100:6767")).toEqual([
      "127.0.0.1:6767",
      "100.100.100.100:6767",
    ]);
    expect(getMainListenAddress(" 127.0.0.1:6767,100.100.100.100:6767")).toBe("127.0.0.1:6767");
    expect(getMainListenAddress("unix:///tmp/paseo.sock,100.100.100.100:6767")).toBe(
      "unix:///tmp/paseo.sock,100.100.100.100:6767",
    );
  });

  it("rejects malformed main and extra listener inputs at their public boundaries", () => {
    expect(() => parseListenString(String.raw`C:\paseo.sock`)).toThrow(
      "Windows path is not a valid listen target",
    );
    expect(() => parseListenString("localhost")).toThrow("Invalid listen string");
    expect(() => parseListenString("localhost:not-a-port")).toThrow("Invalid port");
    expect(() => splitListen("127.0.0.1:6767,unix:///tmp/paseo.sock")).toThrow(
      "Invalid extra TCP listen address",
    );
    expect(() => splitListen("127.0.0.1:6767,127.0.0.1:0")).toThrow(
      "Invalid extra TCP listen address",
    );
    expect(() => splitListen("127.0.0.1:6767,127.0.0.1:65536")).toThrow(
      "Invalid extra TCP listen address",
    );
  });

  it("classifies Tailscale interfaces without trusting a shared-range address on another interface", () => {
    expect(
      inspectTailscaleNetwork(() => ({
        tailscale0: [ipv4("100.100.100.100"), ipv6("fd7a:115c:a1e0::123")],
        eth0: [ipv4("100.100.100.100")],
      })),
    ).toEqual({ addresses: [], otherAddresses: new Set(["100.100.100.100"]) });

    expect(
      inspectTailscaleNetwork(() => ({
        eth0: [ipv4("100.101.102.103")],
        utun4: [ipv4("100.120.121.122"), ipv6("fd7a:115c:a1e0::123")],
      })),
    ).toEqual({
      addresses: ["100.120.121.122"],
      otherAddresses: new Set(["100.101.102.103"]),
    });
  });

  it("reports main listener ownership and normalizes launch overrides without opening a socket", () => {
    const main = { type: "tcp" as const, host: "100.101.102.103", port: 6767 };
    const listeners = createDaemonListeners({
      http: httpServer(),
      listen: "100.101.102.103:6767,100.120.121.122:6767",
      overridden: false,
      getMain: () => main,
      getTailscaleNetwork: () => ({
        addresses: ["100.101.102.103", "100.120.121.122"],
        otherAddresses: new Set(),
      }),
    });

    expect(listeners.status("100.101.102.103:6767")).toEqual({
      tailscale: {
        ip: "100.101.102.103",
        address: "100.101.102.103:6767",
        state: "on",
        lockedBy: "main",
        disconnectsCurrentConnection: false,
      },
      extraListeners: [],
    });

    const overridden = createDaemonListeners({
      http: httpServer(),
      listen: "127.0.0.1:6767",
      overridden: true,
      getMain: () => ({ type: "tcp", host: "127.0.0.1", port: 6767 }),
      getTailscaleNetwork: () => ({ addresses: ["100.101.102.103"], otherAddresses: new Set() }),
    });
    expect(overridden.status()).toMatchObject({
      tailscale: { state: "off", lockedBy: "launch" },
      extraListeners: [],
    });

    const socketMain = createDaemonListeners({
      http: httpServer(),
      listen: "unix:///tmp/paseo.sock",
      overridden: false,
      getMain: () => ({ type: "socket", path: "/tmp/paseo.sock" }),
      getTailscaleNetwork: () => ({ addresses: ["100.101.102.103"], otherAddresses: new Set() }),
    });
    expect(socketMain.status()).toMatchObject({
      tailscale: { state: "off", address: null, lockedBy: "main", mainIsSocket: true },
    });
  });

  it("retries waiting extra listeners and destroys active sockets when removed", async () => {
    const http = httpServer();
    const connectionObserved = vi.fn();
    http.removeAllListeners("connection");
    http.on("connection", connectionObserved);
    const listeners = createExtraListeners(http, 60_000);
    MemoryNetServer.failNextListen = true;

    await listeners.apply(["127.0.0.2:6767"]);
    expect(listeners.status()).toEqual([{ address: "127.0.0.2:6767", state: "waiting" }]);
    expect(MemoryNetServer.instances).toHaveLength(1);

    await listeners.retryWaiting();
    expect(listeners.status()).toEqual([{ address: "127.0.0.2:6767", state: "listening" }]);
    const server = MemoryNetServer.instances[0];
    const socket = server.connect();
    expect(connectionObserved).toHaveBeenCalledWith(socket);
    expect(server.sockets.has(socket)).toBe(true);

    await listeners.apply([]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(server.closeCalls).toBe(1);
    expect(socket.destroyCalls).toBe(1);
    expect(listeners.status()).toEqual([]);
  });
});
