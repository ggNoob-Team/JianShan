import { Duplex, PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decodeNetworkTunnelFrame,
  encodeNetworkTunnelFrame,
  NetworkTunnelCloseReason,
  type DecodedNetworkTunnelFrame,
  type NetworkTunnelFrame,
} from "@getpaseo/protocol/network-tunnel";
import { TunnelMuxClient } from "./tunnel-mux.js";
import type { TunnelWireConnection } from "./tunnel-transport.js";

interface MemoryWire {
  wire: TunnelWireConnection;
  sentFrames: DecodedNetworkTunnelFrame[];
  injectFrame(frame: NetworkTunnelFrame): void;
  drop(error?: Error): void;
  closeCalls: number;
}

function createMemoryWire(ready?: Partial<TunnelWireConnection["ready"]>): MemoryWire {
  const sentFrames: DecodedNetworkTunnelFrame[] = [];
  const binaryListeners = new Set<(bytes: Uint8Array) => void>();
  const closeListeners = new Set<(error?: Error) => void>();
  let closed = false;
  let closeCalls = 0;
  const wire: TunnelWireConnection = {
    ready: {
      maxFramePayloadBytes: ready?.maxFramePayloadBytes ?? 64 * 1024,
      initialStreamWindowBytes: ready?.initialStreamWindowBytes ?? 64 * 1024,
      initialConnectionWindowBytes: ready?.initialConnectionWindowBytes ?? 256 * 1024,
    },
    sendBinary: async (bytes) => {
      if (closed) throw new Error("Wire closed");
      sentFrames.push(decodeNetworkTunnelFrame(bytes));
    },
    onBinary: (handler) => {
      binaryListeners.add(handler);
      return () => binaryListeners.delete(handler);
    },
    onClose: (handler) => {
      closeListeners.add(handler);
      return () => closeListeners.delete(handler);
    },
    close: () => {
      closeCalls += 1;
      if (closed) return;
      closed = true;
      for (const listener of closeListeners) listener();
    },
  };
  return {
    wire,
    sentFrames,
    get closeCalls() {
      return closeCalls;
    },
    injectFrame(frame) {
      const encoded = encodeNetworkTunnelFrame(frame);
      for (const listener of binaryListeners) listener(encoded);
    },
    drop(error) {
      if (closed) return;
      closed = true;
      for (const listener of closeListeners) listener(error);
    },
  };
}

function createSocketPair(): { client: Duplex; server: Duplex } {
  const clientToServer = new PassThrough();
  const serverToClient = new PassThrough();
  const client = new Duplex({
    read() {},
    write(chunk, encoding, callback) {
      clientToServer.write(chunk, encoding, callback);
    },
    final(callback) {
      clientToServer.end(callback);
    },
  });
  const server = new Duplex({
    read() {},
    write(chunk, encoding, callback) {
      serverToClient.write(chunk, encoding, callback);
    },
    final(callback) {
      serverToClient.end(callback);
    },
  });
  clientToServer.on("data", (chunk) => server.push(chunk));
  clientToServer.on("end", () => server.push(null));
  serverToClient.on("data", (chunk) => client.push(chunk));
  serverToClient.on("end", () => client.push(null));
  return { client, server };
}

function openFrame(streamId: number): NetworkTunnelFrame {
  return { type: "opened", streamId, initialWindowBytes: 32 };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("TunnelMuxClient additional lifecycle coverage", () => {
  it("rejects new streams after close, handles late close listeners, and recovers heartbeat failures", () => {
    vi.useFakeTimers();
    const wire = createMemoryWire();
    const mux = new TunnelMuxClient(wire.wire, {
      heartbeatIntervalMs: 10,
      heartbeatTimeoutMs: 50,
    });

    vi.advanceTimersByTime(10);
    expect(wire.sentFrames).toContainEqual(expect.objectContaining({ type: "ping" }));
    vi.advanceTimersByTime(50);
    expect(mux.isClosed()).toBe(true);
    expect(wire.closeCalls).toBe(1);

    const lateCloseErrors: Array<Error | undefined> = [];
    const unsubscribe = mux.onClose((error) => lateCloseErrors.push(error));
    expect(lateCloseErrors).toEqual([undefined]);
    unsubscribe();

    const { server } = createSocketPair();
    return expect(mux.openStream({ host: "localhost", port: 80, socket: server })).resolves.toEqual(
      {
        ok: false,
        reason: NetworkTunnelCloseReason.HostUnreachable,
        message: "Tunnel connection is closed",
      },
    );
  });

  it("keeps multiple stream lifecycles isolated and releases listeners on each close path", async () => {
    const wire = createMemoryWire({
      maxFramePayloadBytes: 4,
      initialStreamWindowBytes: 32,
      initialConnectionWindowBytes: 64,
    });
    const mux = new TunnelMuxClient(wire.wire);
    const first = createSocketPair();
    const second = createSocketPair();
    const firstOpened = vi.fn();
    const secondOpened = vi.fn();

    const firstOpen = mux.openStream({
      host: "first.local",
      port: 3000,
      socket: first.server,
      initialData: Buffer.from("first"),
      onOpened: firstOpened,
    });
    const secondOpen = mux.openStream({
      host: "second.local",
      port: 3001,
      socket: second.server,
      initialData: Buffer.from("second"),
      onOpened: secondOpened,
    });
    wire.injectFrame(openFrame(1));
    wire.injectFrame(openFrame(2));
    expect(await firstOpen).toEqual({ ok: true });
    expect(await secondOpen).toEqual({ ok: true });
    expect(firstOpened).toHaveBeenCalledTimes(1);
    expect(secondOpened).toHaveBeenCalledTimes(1);
    expect(wire.sentFrames.filter((frame) => frame.type === "open")).toMatchObject([
      { type: "open", streamId: 1, host: "first.local", port: 3000 },
      { type: "open", streamId: 2, host: "second.local", port: 3001 },
    ]);

    wire.injectFrame({
      type: "close",
      streamId: 1,
      reason: NetworkTunnelCloseReason.Normal,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(first.server.writableEnded).toBe(true);
    expect(second.server.destroyed).toBe(false);

    const secondClosed = new Promise<void>((resolve) =>
      second.server.once("close", () => resolve()),
    );
    wire.drop(new Error("gateway reset"));
    await secondClosed;
    expect(mux.isClosed()).toBe(true);
    mux.close();
    expect(wire.closeCalls).toBe(0);
  });

  it("returns internal errors when opening fails and handles onOpened exceptions without leaking streams", async () => {
    const failingWire = createMemoryWire();
    failingWire.wire.sendBinary = async () => {
      throw new Error("send failed");
    };
    const failingMux = new TunnelMuxClient(failingWire.wire);
    const failingSocket = createSocketPair().server;
    await expect(
      failingMux.openStream({ host: "fail.local", port: 1, socket: failingSocket }),
    ).resolves.toEqual({
      ok: false,
      reason: NetworkTunnelCloseReason.InternalError,
      message: "send failed",
    });
    failingMux.close();

    const wire = createMemoryWire();
    const mux = new TunnelMuxClient(wire.wire);
    const socket = createSocketPair().server;
    const opening = mux.openStream({
      host: "callback.local",
      port: 2,
      socket,
      onOpened: () => {
        throw new Error("reply construction failed");
      },
    });
    wire.injectFrame(openFrame(1));
    await expect(opening).resolves.toEqual({
      ok: false,
      reason: NetworkTunnelCloseReason.InternalError,
    });
    expect(wire.sentFrames).toContainEqual(
      expect.objectContaining({
        type: "close",
        streamId: 1,
        reason: NetworkTunnelCloseReason.InternalError,
      }),
    );
    mux.close();
  });

  it("restores receive credit after drain and resets streams whose socket cannot accept data", async () => {
    const wire = createMemoryWire({
      maxFramePayloadBytes: 16,
      initialStreamWindowBytes: 32,
      initialConnectionWindowBytes: 32,
    });
    const mux = new TunnelMuxClient(wire.wire);
    let writeCalls = 0;
    const stalled = new Duplex({
      highWaterMark: 1,
      read() {},
      write(_chunk, _encoding, callback) {
        writeCalls += 1;
        callback();
      },
    });
    const opening = mux.openStream({ host: "drain.local", port: 3, socket: stalled });
    wire.injectFrame(openFrame(1));
    expect(await opening).toEqual({ ok: true });

    const originalWrite = stalled.write.bind(stalled);
    stalled.write = () => false;
    wire.injectFrame({ type: "data", streamId: 1, data: Buffer.alloc(16, 0x61) });
    expect(writeCalls).toBe(0);
    expect(wire.sentFrames.filter((frame) => frame.type === "window_update")).toEqual([]);

    stalled.emit("drain");
    expect(wire.sentFrames).toContainEqual(
      expect.objectContaining({ type: "window_update", streamId: 0, creditBytes: 16 }),
    );
    stalled.write = originalWrite;
    stalled.destroy();
    await new Promise<void>((resolve) => stalled.once("close", () => resolve()));

    const unwritableWire = createMemoryWire();
    const unwritableMux = new TunnelMuxClient(unwritableWire.wire);
    const unwritable = createSocketPair().server;
    const openUnwritable = unwritableMux.openStream({
      host: "closed.local",
      port: 4,
      socket: unwritable,
    });
    unwritableWire.injectFrame(openFrame(1));
    expect(await openUnwritable).toEqual({ ok: true });
    unwritable.destroy();
    await new Promise<void>((resolve) => unwritable.once("close", () => resolve()));
    unwritableWire.injectFrame({ type: "data", streamId: 1, data: Buffer.from("late") });
    expect(unwritableWire.sentFrames).toContainEqual(
      expect.objectContaining({
        type: "close",
        streamId: 1,
        reason: NetworkTunnelCloseReason.Reset,
      }),
    );
    unwritableMux.close();
  });
});
