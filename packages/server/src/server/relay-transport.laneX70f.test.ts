import { afterEach, describe, expect, test, vi } from "vitest";
import pino from "pino";
import { startRelayTransport } from "./relay-transport.js";

class MemoryRelayWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;

  readyState = MemoryRelayWebSocket.CONNECTING;
  bufferedAmount = 0;
  terminateCalls = 0;
  private readonly listeners = new Map<string, Array<(...args: unknown[]) => void>>();

  constructor(readonly url: string) {}

  on(event: string, listener: (...args: unknown[]) => void): void {
    const listeners = this.listeners.get(event) ?? [];
    listeners.push(listener);
    this.listeners.set(event, listeners);
  }

  once(event: string, listener: (...args: unknown[]) => void): void {
    const wrapped = (...args: unknown[]) => {
      this.off(event, wrapped);
      listener(...args);
    };
    this.on(event, wrapped);
  }

  send(_data: string | Uint8Array | ArrayBuffer, callback?: (error?: Error) => void): void {
    if (this.readyState !== MemoryRelayWebSocket.OPEN) {
      throw new Error("WebSocket is not open");
    }
    callback?.();
  }

  close(code = 1000, reason = ""): void {
    this.readyState = MemoryRelayWebSocket.CLOSED;
    this.emit("close", code, reason);
  }

  terminate(): void {
    this.terminateCalls += 1;
    this.readyState = MemoryRelayWebSocket.CLOSED;
    this.emit("close", 1006, "");
  }

  ping(): void {
    if (this.readyState !== MemoryRelayWebSocket.OPEN) {
      throw new Error("WebSocket is not open");
    }
  }

  open(): void {
    this.readyState = MemoryRelayWebSocket.OPEN;
    this.emit("open");
  }

  message(data: unknown, isBinary = data instanceof ArrayBuffer || ArrayBuffer.isView(data)): void {
    this.emit("message", data, isBinary);
  }

  private off(event: string, listener: (...args: unknown[]) => void): void {
    const listeners = this.listeners.get(event) ?? [];
    this.listeners.set(
      event,
      listeners.filter((entry) => entry !== listener),
    );
  }

  private emit(event: string, ...args: unknown[]): void {
    for (const listener of (this.listeners.get(event) ?? []).slice()) listener(...args);
  }
}

function createRelaySockets(): {
  sockets: MemoryRelayWebSocket[];
  createWebSocket(url: string): MemoryRelayWebSocket;
} {
  const sockets: MemoryRelayWebSocket[] = [];
  return {
    sockets,
    createWebSocket(url) {
      const socket = new MemoryRelayWebSocket(url);
      sockets.push(socket);
      return socket;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("relay transport routing and recovery", () => {
  test("routes synced clients once, forwards messages, and recreates a disconnected data path", async () => {
    const relay = createRelaySockets();
    const attached: unknown[] = [];
    const received: Array<{ data: string | Uint8Array; binary: boolean }> = [];
    const controller = startRelayTransport({
      logger: pino({ level: "silent" }),
      attachSocket: async (socket, metadata) => {
        attached.push(metadata);
        socket.on("message", (data, binary) => {
          if (typeof data === "string") {
            received.push({ data, binary: binary === true });
            return;
          }
          if (data instanceof Uint8Array) {
            received.push({ data, binary: binary === true });
            return;
          }
          throw new Error("Unexpected relay message type");
        });
      },
      relayEndpoint: "relay.invalid:443",
      relayUseTls: true,
      serverId: "srv_lane_x70f",
      createWebSocket: relay.createWebSocket,
    });

    try {
      const control = relay.sockets[0]!;
      control.open();
      control.message(
        JSON.stringify({ type: "sync", connectionIds: ["client-a", "client-a", "", "client-b"] }),
      );
      expect(relay.sockets).toHaveLength(3);
      expect(relay.sockets[1]!.url).toContain("connectionId=client-a");
      expect(relay.sockets[2]!.url).toContain("connectionId=client-b");

      relay.sockets[1]!.open();
      relay.sockets[2]!.open();
      expect(attached).toHaveLength(2);
      expect(attached).toEqual([
        {
          transport: "relay",
          externalSessionKey: "session:client-a",
          relayConnectionId: "client-a",
        },
        {
          transport: "relay",
          externalSessionKey: "session:client-b",
          relayConnectionId: "client-b",
        },
      ]);

      relay.sockets[1]!.message("request-a", false);
      relay.sockets[2]!.message(new Uint8Array([4, 5, 6]), true);
      expect(received).toEqual([
        { data: "request-a", binary: false },
        { data: new Uint8Array([4, 5, 6]), binary: true },
      ]);

      control.message(JSON.stringify({ type: "connected", connectionId: "client-a" }));
      expect(relay.sockets).toHaveLength(3);
      control.message(JSON.stringify({ type: "disconnected", connectionId: "client-a" }));
      expect(relay.sockets[1]!.readyState).toBe(MemoryRelayWebSocket.CLOSED);

      control.message(JSON.stringify({ type: "connected", connectionId: "client-a" }));
      expect(relay.sockets).toHaveLength(4);
      expect(relay.sockets[3]!.url).toContain("connectionId=client-a");
    } finally {
      await controller.stop();
    }
  });

  test("terminates a stalled data socket, retries control after close, and stops retrying after shutdown", async () => {
    vi.useFakeTimers();
    const relay = createRelaySockets();
    const controller = startRelayTransport({
      logger: pino({ level: "silent" }),
      attachSocket: async () => {},
      relayEndpoint: "relay.invalid:443",
      relayUseTls: true,
      serverId: "srv_lane_x70f",
      createWebSocket: relay.createWebSocket,
    });

    const control = relay.sockets[0]!;
    control.open();
    control.message(JSON.stringify({ type: "connected", connectionId: "stalled" }));
    const data = relay.sockets[1]!;
    vi.advanceTimersByTime(14_999);
    expect(data.terminateCalls).toBe(0);
    vi.advanceTimersByTime(1);
    expect(data.terminateCalls).toBe(1);

    control.close(1006, "control lost");
    expect(relay.sockets).toHaveLength(2);
    vi.advanceTimersByTime(999);
    expect(relay.sockets).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(relay.sockets).toHaveLength(3);
    expect(relay.sockets[2]!.url).toContain("role=server");

    await controller.stop();
    vi.advanceTimersByTime(30_000);
    expect(relay.sockets).toHaveLength(3);
  });
});
