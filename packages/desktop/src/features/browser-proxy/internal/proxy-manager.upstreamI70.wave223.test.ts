import { Duplex, PassThrough } from "node:stream";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  decodeNetworkTunnelFrame,
  encodeNetworkTunnelFrame,
  NetworkTunnelCloseReason,
  type NetworkTunnelFrame,
} from "@getpaseo/protocol/network-tunnel";
import type { BrowserProxySessionLike } from "./proxy-manager.js";
import type { TunnelWireConnection } from "./tunnel-transport.js";

class MemoryServer {
  public readonly port = 48000;
  public connectionHandler: ((socket: Duplex) => void) | null = null;
  public listen(_port: number, _host: string, callback: () => void): this {
    callback();
    return this;
  }
  public address(): { port: number } {
    return { port: this.port };
  }
  public once(): this {
    return this;
  }
  public off(): this {
    return this;
  }
  public on(): this {
    return this;
  }
  public close(callback?: () => void): void {
    callback?.();
  }
}

const netMock = vi.hoisted(() => ({
  servers: [] as MemoryServer[],
  createServer: vi.fn((handler: (socket: Duplex) => void) => {
    const server = new MemoryServer();
    server.connectionHandler = handler;
    netMock.servers.push(server);
    return server;
  }),
}));
vi.doMock("node:net", () => ({ default: netMock, createServer: netMock.createServer }));

let createBrowserProxyManager: typeof import("./proxy-manager.js").createBrowserProxyManager;
beforeAll(async () => {
  ({ createBrowserProxyManager } = await import("./proxy-manager.js"));
});

function socketPair(): { client: Duplex; server: Duplex } {
  const aToB = new PassThrough();
  const bToA = new PassThrough();
  const client = new Duplex({
    read() {},
    write(chunk, encoding, callback) {
      aToB.write(chunk, encoding, callback);
    },
    final: (callback) => aToB.end(callback),
  });
  const server = new Duplex({
    read() {},
    write(chunk, encoding, callback) {
      bToA.write(chunk, encoding, callback);
    },
    final: (callback) => bToA.end(callback),
  });
  aToB.on("data", (chunk) => server.push(chunk));
  aToB.on("end", () => server.push(null));
  bToA.on("data", (chunk) => client.push(chunk));
  bToA.on("end", () => client.push(null));
  return { client, server };
}

function session(): BrowserProxySessionLike {
  return {
    setProxy: async () => {},
    closeAllConnections: async () => {},
    resolveProxy: async () => "SOCKS5 127.0.0.1:48000",
  };
}

function wireWithOpenRejection(): TunnelWireConnection {
  const binaryListeners = new Set<(bytes: Uint8Array) => void>();
  return {
    ready: {
      maxFramePayloadBytes: 1024,
      initialStreamWindowBytes: 4096,
      initialConnectionWindowBytes: 8192,
    },
    sendBinary: async (bytes) => {
      const frame = decodeNetworkTunnelFrame(bytes);
      if (frame.type === "open") {
        const rejected: NetworkTunnelFrame = {
          type: "close",
          streamId: frame.streamId,
          reason: NetworkTunnelCloseReason.PolicyDenied,
          message: "blocked by host policy",
        };
        const encoded = encodeNetworkTunnelFrame(rejected);
        for (const listener of binaryListeners) listener(encoded);
      }
    },
    onBinary: (listener) => {
      binaryListeners.add(listener);
      return () => binaryListeners.delete(listener);
    },
    onClose: () => () => {},
    close: () => {},
  };
}

async function readBytes(stream: Duplex, count: number): Promise<Buffer> {
  return await new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    const onData = (chunk: Buffer) => {
      chunks.push(chunk);
      total += chunk.length;
      if (total >= count) {
        cleanup();
        resolve(Buffer.concat(chunks).subarray(0, count));
      }
    };
    const onEnd = () => {
      cleanup();
      reject(new Error("unexpected SOCKS EOF"));
    };
    const cleanup = () => {
      stream.off("data", onData);
      stream.off("end", onEnd);
    };
    stream.on("data", onData);
    stream.on("end", onEnd);
  });
}

describe("proxy manager wave223 lifecycle", () => {
  it("rejects an unauthorized local socket before reading the SOCKS handshake", async () => {
    netMock.servers.length = 0;
    const manager = createBrowserProxyManager({
      requestTicket: async () => "ticket",
      openTunnelWire: async () => wireWithOpenRejection(),
      getSessionForPartition: () => session(),
      verifySocketOwner: async () => false,
    });
    await manager.ensureHostProxy({ serverId: "server-a", target: "http://host.test:6767" });
    const pair = socketPair();
    const server = netMock.servers[0];
    if (!server?.connectionHandler) throw new Error("memory server was not created");
    Object.defineProperty(pair.server, "remoteAddress", { value: "127.0.0.1" });
    Object.defineProperty(pair.server, "remotePort", { value: 48001 });
    server.connectionHandler(pair.server);
    await new Promise((resolve) => setImmediate(resolve));
    expect(pair.server.destroyed).toBe(true);
    await manager.disposeAll();
  });

  it("maps a remote stream rejection to a SOCKS reply and releases the host", async () => {
    netMock.servers.length = 0;
    const manager = createBrowserProxyManager({
      requestTicket: async () => "ticket",
      openTunnelWire: async () => wireWithOpenRejection(),
      getSessionForPartition: () => session(),
      verifySocketOwner: async () => true,
    });
    await manager.ensureHostProxy({ serverId: "server-b", target: "http://host.test:6767" });
    const pair = socketPair();
    const server = netMock.servers[0];
    if (!server?.connectionHandler) throw new Error("memory server was not created");
    Object.defineProperty(pair.server, "remoteAddress", { value: "127.0.0.1" });
    Object.defineProperty(pair.server, "remotePort", { value: 48002 });
    server.connectionHandler(pair.server);
    pair.client.write(Buffer.from([0x05, 0x01, 0x00]));
    await readBytes(pair.client, 2);
    pair.client.write(
      Buffer.from([0x05, 0x01, 0x00, 0x03, 0x0b, ...Buffer.from("blocked.test"), 0x01, 0xbb]),
    );
    const reply = await readBytes(pair.client, 10);
    expect(reply[1]).toBe(0x02);
    await manager.releaseHostProxy("server-b");
    expect(manager.getHostProxyStatus("server-b")).toBeNull();
  });
});
