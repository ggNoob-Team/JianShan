import { Duplex, PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  decodeNetworkTunnelFrame,
  encodeNetworkTunnelFrame,
  NetworkTunnelCloseReason,
  type NetworkTunnelFrame,
} from "@getpaseo/protocol/network-tunnel";
import { TunnelMuxClient } from "./tunnel-mux.js";
import type { TunnelWireConnection } from "./tunnel-transport.js";

function wireHarness() {
  const binaryListeners = new Set<(bytes: Uint8Array) => void>();
  const closeListeners = new Set<(error?: Error) => void>();
  const sent: NetworkTunnelFrame[] = [];
  let closed = false;
  const wire: TunnelWireConnection = {
    ready: {
      maxFramePayloadBytes: 32,
      initialStreamWindowBytes: 64,
      initialConnectionWindowBytes: 96,
    },
    sendBinary: async (bytes) => {
      const frame = decodeNetworkTunnelFrame(bytes);
      sent.push(frame);
    },
    onBinary: (listener) => {
      binaryListeners.add(listener);
      return () => binaryListeners.delete(listener);
    },
    onClose: (listener) => {
      closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    close: () => {
      closed = true;
      for (const listener of closeListeners) listener();
    },
  };
  function inject(frame: NetworkTunnelFrame): void {
    const bytes = encodeNetworkTunnelFrame(frame);
    for (const listener of binaryListeners) listener(bytes);
  }
  return { wire, sent, inject, close: () => wire.close(), isClosed: () => closed };
}

function socketPair(): { client: Duplex; server: Duplex } {
  const aToB = new PassThrough();
  const bToA = new PassThrough();
  const client = new Duplex({
    read() {},
    write(chunk, encoding, callback) {
      aToB.write(chunk, encoding, callback);
    },
    final(callback) {
      aToB.end(callback);
    },
  });
  bToA.on("data", (chunk) => client.push(chunk));
  bToA.on("end", () => client.push(null));
  const server = new Duplex({
    read() {},
    write(chunk, encoding, callback) {
      bToA.write(chunk, encoding, callback);
    },
    final(callback) {
      bToA.end(callback);
    },
  });
  aToB.on("data", (chunk) => server.push(chunk));
  aToB.on("end", () => server.push(null));
  return { client, server };
}

describe("tunnel mux upstream behavior", () => {
  it("times out an unresponsive open and closes the wire before a retry", async () => {
    const fake = wireHarness();
    const mux = new TunnelMuxClient(fake.wire, { heartbeatIntervalMs: 0 });
    const stream = socketPair();

    await expect(
      mux.openStream({ host: "unresponsive.test", port: 443, socket: stream.server, timeoutMs: 1 }),
    ).resolves.toEqual({
      ok: false,
      reason: NetworkTunnelCloseReason.Timeout,
      message: "Timed out opening remote tunnel stream",
    });

    expect(mux.isClosed()).toBe(true);
    expect(fake.isClosed()).toBe(true);
    await expect(
      mux.openStream({ host: "retry.test", port: 443, socket: socketPair().server }),
    ).resolves.toEqual({
      ok: false,
      reason: NetworkTunnelCloseReason.HostUnreachable,
      message: "Tunnel connection is closed",
    });
  });

  it("keeps two opened streams isolated while forwarding data and half-close cleanup", async () => {
    const fake = wireHarness();
    const mux = new TunnelMuxClient(fake.wire, { heartbeatIntervalMs: 0 });
    const first = socketPair();
    const second = socketPair();
    const firstOpen = mux.openStream({ host: "one.test", port: 443, socket: first.server });
    const secondOpen = mux.openStream({ host: "two.test", port: 8443, socket: second.server });
    await Promise.resolve();
    fake.inject({ type: "opened", streamId: 1, initialWindowBytes: 64 });
    fake.inject({ type: "opened", streamId: 2, initialWindowBytes: 64 });
    await expect(firstOpen).resolves.toEqual({ ok: true });
    await expect(secondOpen).resolves.toEqual({ ok: true });

    const firstData = new Promise<Buffer>((resolve) =>
      first.client.once("data", (chunk: Buffer) => resolve(chunk)),
    );
    const secondData = new Promise<Buffer>((resolve) =>
      second.client.once("data", (chunk: Buffer) => resolve(chunk)),
    );
    fake.inject({ type: "data", streamId: 1, data: Buffer.from("one") });
    fake.inject({ type: "data", streamId: 2, data: Buffer.from("two") });
    expect((await firstData).toString()).toBe("one");
    expect((await secondData).toString()).toBe("two");

    fake.inject({ type: "half_close", streamId: 1 });
    await new Promise<void>((resolve) => first.client.once("end", () => resolve()));
    fake.close();
    expect(mux.isClosed()).toBe(true);
    expect(first.server.destroyed).toBe(true);
    expect(second.server.destroyed).toBe(true);
  });

  it("notifies each close listener once and releases listener registrations", () => {
    const fake = wireHarness();
    const mux = new TunnelMuxClient(fake.wire, { heartbeatIntervalMs: 0 });
    const errors: Array<string | undefined> = [];
    const unsubscribe = mux.onClose((error) => errors.push(error?.message));

    unsubscribe();
    mux.close();
    mux.close();
    expect(errors).toEqual([]);
    expect(mux.isClosed()).toBe(true);
  });
});
