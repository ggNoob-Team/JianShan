import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decodeNetworkTunnelFrame,
  encodeNetworkTunnelFrame,
  NetworkTunnelCloseReason,
  type DecodedNetworkTunnelFrame,
  type NetworkTunnelFrame,
} from "@getpaseo/protocol/network-tunnel";
import { MAX_PHYSICAL_SOCKET_BUFFERED_BYTES } from "../../websocket/physical-socket.js";
import { TunnelSession, type TunnelSocketLike } from "./tunnel-session.js";

const { MemoryTcpSocket } = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void;

  class MemoryTcpSocketImpl {
    static readonly instances: MemoryTcpSocketImpl[] = [];
    static nextConnectError: string | null = null;
    static hangNextConnect = false;

    readonly listeners = new Map<string, Listener[]>();
    readonly writes: Uint8Array[] = [];
    readonly connectOptions: Array<Record<string, unknown>> = [];
    destroyed = false;
    paused = false;
    pauseCalls = 0;
    resumeCalls = 0;
    endCalls = 0;
    noDelayCalls = 0;
    writeResult = true;

    constructor() {
      MemoryTcpSocketImpl.instances.push(this);
    }

    static reset(): void {
      MemoryTcpSocketImpl.instances.length = 0;
      MemoryTcpSocketImpl.nextConnectError = null;
      MemoryTcpSocketImpl.hangNextConnect = false;
    }

    on(event: string, listener: Listener): this {
      const listeners = this.listeners.get(event) ?? [];
      listeners.push(listener);
      this.listeners.set(event, listeners);
      return this;
    }

    once(event: string, listener: Listener): this {
      const onceListener: Listener = (...args) => {
        this.removeListener(event, onceListener);
        listener(...args);
      };
      return this.on(event, onceListener);
    }

    removeListener(event: string, listener: Listener): this {
      const listeners = this.listeners.get(event) ?? [];
      this.listeners.set(
        event,
        listeners.filter((candidate) => candidate !== listener),
      );
      return this;
    }

    emit(event: string, ...args: unknown[]): void {
      for (const listener of (this.listeners.get(event) ?? []).slice()) listener(...args);
    }

    connect(options: Record<string, unknown>): this {
      this.connectOptions.push(options);
      if (MemoryTcpSocketImpl.hangNextConnect) return this;
      const errorCode = MemoryTcpSocketImpl.nextConnectError;
      MemoryTcpSocketImpl.nextConnectError = null;
      queueMicrotask(() => {
        if (errorCode) {
          const error = new Error(`memory connect failed: ${errorCode}`) as NodeJS.ErrnoException;
          error.code = errorCode;
          this.emit("error", error);
        } else {
          this.emit("connect");
        }
      });
      return this;
    }

    setNoDelay(): this {
      this.noDelayCalls += 1;
      return this;
    }

    write(data: Uint8Array): boolean {
      this.writes.push(data.slice());
      return this.writeResult;
    }

    pause(): this {
      this.paused = true;
      this.pauseCalls += 1;
      return this;
    }

    resume(): this {
      this.paused = false;
      this.resumeCalls += 1;
      return this;
    }

    end(): this {
      this.endCalls += 1;
      return this;
    }

    destroy(): this {
      if (this.destroyed) return this;
      this.destroyed = true;
      this.emit("close", false);
      return this;
    }
  }

  return { MemoryTcpSocket: MemoryTcpSocketImpl };
});

vi.mock("node:net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:net")>()),
  Socket: MemoryTcpSocket,
}));

class MemoryWebSocket implements TunnelSocketLike {
  readyState = 1;
  bufferedAmount = 0;
  readonly sentText: string[] = [];
  readonly sentFrames: DecodedNetworkTunnelFrame[] = [];
  readonly closes: Array<{ code?: number; reason?: string }> = [];
  readonly terminated: string[] = [];
  private readonly listeners = new Map<string, Array<(...args: unknown[]) => void>>();

  send(data: string | Uint8Array | ArrayBuffer, callback?: (error?: Error) => void): void {
    if (typeof data === "string") this.sentText.push(data);
    else {
      const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : data;
      this.sentFrames.push(decodeNetworkTunnelFrame(bytes));
    }
    callback?.();
  }

  close(code?: number, reason?: string): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.closes.push({ code, reason });
    this.emit("close", code ?? 1000, reason ?? "");
  }

  terminate(): void {
    this.terminated.push("terminated");
    this.close(1006, "terminated");
  }

  on(event: "message" | "close" | "error", listener: (...args: unknown[]) => void): void {
    const listeners = this.listeners.get(event) ?? [];
    listeners.push(listener);
    this.listeners.set(event, listeners);
  }

  once(event: "close" | "error", listener: (...args: unknown[]) => void): void {
    this.on(event, listener);
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of (this.listeners.get(event) ?? []).slice()) listener(...args);
  }

  receive(frame: NetworkTunnelFrame): void {
    this.emit("message", Buffer.from(encodeNetworkTunnelFrame(frame)), true);
  }
}

const logger = pino({ level: "silent" });

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function frameOf(ws: MemoryWebSocket, predicate: (frame: DecodedNetworkTunnelFrame) => boolean) {
  const frame = ws.sentFrames.find(predicate);
  if (!frame) throw new Error("Expected tunnel frame was not sent");
  return frame;
}

function openSession(options: Partial<ConstructorParameters<typeof TunnelSession>[0]> = {}) {
  const ws = new MemoryWebSocket();
  const session = new TunnelSession({
    ws,
    principalId: "principal-memory",
    logger,
    resolveHost: async () => [{ address: "192.0.2.10", family: 4 }],
    ...options,
  });
  return { session, ws };
}

afterEach(() => {
  vi.useRealTimers();
  MemoryTcpSocket.reset();
});

describe("TunnelSession Wave201 offline lifecycle and flow control", () => {
  it("opens an in-memory stream, chunks outbound TCP data, pauses at credit exhaustion, and resumes after window updates", async () => {
    const { session, ws } = openSession({
      maxFramePayloadBytes: 2,
      initialStreamWindowBytes: 4,
      initialConnectionWindowBytes: 4,
    });
    ws.receive({ type: "open", streamId: 1, host: "memory.test", port: 443 });
    await flush();

    expect(frameOf(ws, (frame) => frame.type === "opened")).toMatchObject({
      type: "opened",
      streamId: 1,
      initialWindowBytes: 4,
    });
    const tcp = MemoryTcpSocket.instances[0];
    tcp.emit("data", Buffer.from("abcdef"));

    expect(
      ws.sentFrames
        .filter((frame) => frame.type === "data")
        .map((frame) => Buffer.from(frame.data).toString()),
    ).toEqual(["ab", "cd"]);
    expect(tcp.paused).toBe(true);
    expect(tcp.pauseCalls).toBe(1);

    ws.receive({ type: "window_update", streamId: 1, creditBytes: 4 });
    ws.receive({ type: "window_update", streamId: 0, creditBytes: 4 });
    expect(
      ws.sentFrames
        .filter((frame) => frame.type === "data")
        .map((frame) => Buffer.from(frame.data).toString()),
    ).toEqual(["ab", "cd", "ef"]);
    expect(tcp.paused).toBe(false);
    expect(tcp.resumeCalls).toBe(1);

    tcp.emit("end");
    expect(frameOf(ws, (frame) => frame.type === "half_close")).toMatchObject({
      type: "half_close",
      streamId: 1,
    });
    ws.receive({ type: "half_close", streamId: 1 });
    expect(tcp.destroyed).toBe(true);
    expect(session.activeStreamCount).toBe(0);
  });

  it("credits inbound data after TCP drain and cleans up a completed half-close", async () => {
    const { session, ws } = openSession({
      initialStreamWindowBytes: 8,
      initialConnectionWindowBytes: 8,
    });
    ws.receive({ type: "open", streamId: 4, host: "memory.test", port: 80 });
    await flush();
    const tcp = MemoryTcpSocket.instances[0];
    tcp.writeResult = false;

    ws.receive({ type: "data", streamId: 4, data: Uint8Array.from([1, 2, 3, 4]) });
    expect(tcp.writes).toEqual([Uint8Array.from([1, 2, 3, 4])]);
    expect(ws.sentFrames.some((frame) => frame.type === "window_update")).toBe(false);

    tcp.emit("drain");
    const updates = ws.sentFrames.filter((frame) => frame.type === "window_update");
    expect(updates).toMatchObject([
      { type: "window_update", streamId: 4, creditBytes: 4 },
      { type: "window_update", streamId: 0, creditBytes: 4 },
    ]);

    ws.receive({ type: "half_close", streamId: 4 });
    expect(tcp.endCalls).toBe(1);
    tcp.emit("end");
    expect(frameOf(ws, (frame) => frame.type === "half_close")).toMatchObject({
      type: "half_close",
      streamId: 4,
    });
    expect(tcp.destroyed).toBe(true);
    expect(session.activeStreamCount).toBe(0);
  });

  it.each([
    ["ECONNREFUSED", NetworkTunnelCloseReason.ConnectRefused],
    ["EHOSTUNREACH", NetworkTunnelCloseReason.HostUnreachable],
    ["ETIMEDOUT", NetworkTunnelCloseReason.Timeout],
  ] as const)(
    "maps in-memory connect failure %s and releases its reserved stream",
    async (code, reason) => {
      if (code === "ETIMEDOUT") {
        vi.useFakeTimers();
        MemoryTcpSocket.hangNextConnect = true;
      } else {
        MemoryTcpSocket.nextConnectError = code;
      }
      const { session, ws } = openSession({ connectTimeoutMs: 25 });
      ws.receive({ type: "open", streamId: 7, host: "memory.test", port: 443 });
      if (code === "ETIMEDOUT") await vi.advanceTimersByTimeAsync(100);
      else await flush();

      const close = frameOf(ws, (frame) => frame.type === "close" && frame.streamId === 7);
      expect(close).toMatchObject({ type: "close", streamId: 7, reason });
      expect(session.activeStreamCount).toBe(0);
    },
  );

  it("rejects duplicate and unexpected client frames without leaking a pending stream", async () => {
    MemoryTcpSocket.hangNextConnect = true;
    const { session, ws } = openSession({ maxConcurrentStreams: 1 });
    ws.receive({ type: "open", streamId: 9, host: "memory.test", port: 443 });
    ws.receive({ type: "open", streamId: 9, host: "memory.test", port: 443 });
    expect(frameOf(ws, (frame) => frame.type === "close" && frame.streamId === 9)).toMatchObject({
      reason: NetworkTunnelCloseReason.ProtocolError,
    });
    ws.receive({ type: "opened", streamId: 99, initialWindowBytes: 1 });
    expect(ws.closes).toEqual([{ code: 1002, reason: "Unexpected Opened frame from client" }]);
    session.close();
    expect(session.activeStreamCount).toBe(0);
  });

  it("terminates on physical outbound high water and invokes close cleanup once", () => {
    const ws = new MemoryWebSocket();
    ws.bufferedAmount = MAX_PHYSICAL_SOCKET_BUFFERED_BYTES;
    let closed = 0;
    const session = new TunnelSession({
      ws,
      principalId: "principal-memory",
      logger,
      onClose: () => {
        closed += 1;
      },
    });
    expect(session.isClosed).toBe(true);
    expect(ws.terminated).toEqual(["terminated"]);
    expect(closed).toBe(1);
    session.close();
    expect(closed).toBe(1);
  });
});
