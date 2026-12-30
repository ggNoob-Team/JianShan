import type { DaemonTransport, HostTransportSpec } from "@getpaseo/client/node/lean";
import { beforeEach, describe, expect, it, vi } from "vitest";

type TunnelTransportModule = typeof import("./tunnel-transport.js");
type LocalTransportTarget = import("../../../daemon/local-transport.js").LocalTransportTarget;
type PipeTransportTarget = LocalTransportTarget & { transportType: "pipe" };

interface MemoryTransport extends DaemonTransport {
  readonly sent: Array<string | Uint8Array | ArrayBuffer>;
  readonly closeCalls: number;
  emitOpen(): void;
  emitMessage(data: unknown, isBinary: boolean): void;
  emitError(event?: unknown): void;
  emitClose(event?: unknown): void;
}

interface MemoryTransportAttempt {
  readonly target: HostTransportSpec;
  readonly timeoutMs: number | undefined;
  readonly transport: MemoryTransport;
}

interface MemoryHarness {
  readonly attempts: MemoryTransportAttempt[];
  readonly pipePathCalls: PipeTransportTarget[];
  enqueueTransport(): MemoryTransport;
  resolvePipePath: typeof import("../../../daemon/local-transport.js").resolveLocalTransportSocketPath;
}

function createMemoryTransport(): MemoryTransport {
  const openHandlers = new Set<() => void>();
  const messageHandlers = new Set<(data: unknown, isBinary: boolean) => void>();
  const closeHandlers = new Set<(event?: unknown) => void>();
  const errorHandlers = new Set<(event?: unknown) => void>();
  const sent: Array<string | Uint8Array | ArrayBuffer> = [];
  let closeCalls = 0;

  return {
    sent,
    get closeCalls() {
      return closeCalls;
    },
    send(data) {
      sent.push(data);
    },
    close() {
      closeCalls += 1;
    },
    onOpen(handler) {
      openHandlers.add(handler);
      return () => openHandlers.delete(handler);
    },
    onMessage(handler) {
      messageHandlers.add(handler);
      return () => messageHandlers.delete(handler);
    },
    onClose(handler) {
      closeHandlers.add(handler);
      return () => closeHandlers.delete(handler);
    },
    onError(handler) {
      errorHandlers.add(handler);
      return () => errorHandlers.delete(handler);
    },
    emitOpen() {
      for (const handler of openHandlers) handler();
    },
    emitMessage(data, isBinary) {
      for (const handler of messageHandlers) handler(data, isBinary);
    },
    emitError(event) {
      for (const handler of errorHandlers) handler(event);
    },
    emitClose(event) {
      for (const handler of closeHandlers) handler(event);
    },
  };
}

function createMemoryHarness(): MemoryHarness {
  const attempts: MemoryTransportAttempt[] = [];
  const pipePathCalls: MemoryHarness["pipePathCalls"] = [];
  const transports: MemoryTransport[] = [];

  vi.doMock("@getpaseo/client/node/lean", () => ({
    parseHostTarget: (input: string) => {
      const socketPath = input.replace(/^pipe:\/\//, "");
      return {
        kind: "socket",
        socketPath,
        description: `pipe://${socketPath}`,
        url: "ws://localhost/ws",
      };
    },
    createHostTransportFactory: (
      target: HostTransportSpec,
      _budget: unknown,
      options: { connectTimeoutMs?: number },
    ) => {
      const transport = transports.shift();
      if (!transport) throw new Error("No memory transport queued");
      attempts.push({ target, timeoutMs: options.connectTimeoutMs, transport });
      return () => transport;
    },
  }));
  vi.doMock("../../../daemon/local-transport.js", () => ({
    resolveLocalTransportSocketPath: vi.fn(async (input: PipeTransportTarget) => {
      pipePathCalls.push(input);
      return `${input.transportPath}-refreshed`;
    }),
  }));
  vi.doMock("../../../daemon/ssh-proxy.js", () => ({
    buildSshSpawnEnv: vi.fn(() => ({ PASEO_MEMORY_TRANSPORT: "1" })),
  }));

  const resolvePipePath: MemoryHarness["resolvePipePath"] = async (target) => {
    if (target.transportType !== "pipe") {
      throw new Error("Expected a pipe target");
    }
    const pipeTarget: PipeTransportTarget = {
      transportType: "pipe",
      transportPath: target.transportPath,
      ...(target.serverId ? { serverId: target.serverId } : {}),
    };
    pipePathCalls.push(pipeTarget);
    return `${pipeTarget.transportPath}-refreshed`;
  };

  return {
    attempts,
    pipePathCalls,
    enqueueTransport() {
      const transport = createMemoryTransport();
      transports.push(transport);
      return transport;
    },
    resolvePipePath,
  };
}

function readyMessage() {
  return JSON.stringify({
    type: "tunnel_ready",
    maxFramePayloadBytes: 65_536,
    initialStreamWindowBytes: 524_288,
    initialConnectionWindowBytes: 4_194_304,
  });
}

async function openReadyConnection(
  openTunnelWireConnection: TunnelTransportModule["openTunnelWireConnection"],
  transport: MemoryTransport,
  target: HostTransportSpec = "tcp://127.0.0.1:6767",
) {
  const opening = openTunnelWireConnection({ target, ticket: "ticket-1", timeoutMs: 100 });
  await Promise.resolve();
  transport.emitOpen();
  await Promise.resolve();
  transport.emitMessage(readyMessage(), false);
  return opening;
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});

describe("tunnel transport", () => {
  it("refreshes pipe targets and exposes a ready wire with binary forwarding", async () => {
    const harness = createMemoryHarness();
    const { openTunnelWireConnection, resolveTunnelTarget } = await import("./tunnel-transport.js");
    const transport = harness.enqueueTransport();
    const pipeTarget = {
      via: "pipe://stale-socket",
      serverId: "host-1",
      originServerId: "origin-1",
    } satisfies HostTransportSpec;

    const refreshed = await resolveTunnelTarget(pipeTarget, harness.resolvePipePath);
    expect(refreshed).toEqual({
      ...pipeTarget,
      via: "pipe://stale-socket-refreshed",
    });
    expect(harness.pipePathCalls).toEqual([
      {
        transportType: "pipe",
        transportPath: "stale-socket",
        serverId: "origin-1",
      },
    ]);

    const wire = await openReadyConnection(openTunnelWireConnection, transport);
    expect(harness.attempts).toEqual([
      {
        target: "tcp://127.0.0.1:6767",
        timeoutMs: 100,
        transport,
      },
    ]);
    expect(transport.sent).toEqual([JSON.stringify({ type: "tunnel_hello", ticket: "ticket-1" })]);
    expect(wire.ready).toEqual({
      maxFramePayloadBytes: 65_536,
      initialStreamWindowBytes: 524_288,
      initialConnectionWindowBytes: 4_194_304,
    });

    const received: Uint8Array[] = [];
    const unsubscribe = wire.onBinary((bytes) => received.push(bytes));
    const frame = new Uint8Array([1, 2, 3, 255]);
    transport.emitMessage(frame.buffer, true);
    expect(received).toEqual([frame]);

    const outbound = new Uint8Array([9, 8, 7]);
    await wire.sendBinary(outbound);
    expect(transport.sent).toEqual([
      JSON.stringify({ type: "tunnel_hello", ticket: "ticket-1" }),
      outbound,
    ]);

    const closed: Array<Error | undefined> = [];
    wire.onClose((error) => closed.push(error));
    unsubscribe();
    wire.close();
    expect(transport.closeCalls).toBe(1);
    expect(closed).toEqual([undefined]);
    await expect(wire.sendBinary(new Uint8Array([0]))).rejects.toThrow(
      "Tunnel transport is closed",
    );
  });

  it("rejects a tunnel refusal and closes the transport on handshake timeout", async () => {
    const harness = createMemoryHarness();
    const { openTunnelWireConnection } = await import("./tunnel-transport.js");
    const refusedTransport = harness.enqueueTransport();
    const timeoutTransport = harness.enqueueTransport();
    const refused = openTunnelWireConnection({
      target: "tcp://127.0.0.1:6767",
      ticket: "bad-ticket",
      timeoutMs: 100,
    });
    await Promise.resolve();
    refusedTransport.emitOpen();
    await Promise.resolve();
    refusedTransport.emitMessage(
      JSON.stringify({ type: "tunnel_error", code: "invalid_ticket", message: "Rejected" }),
      false,
    );
    await expect(refused).rejects.toMatchObject({
      name: "TunnelHandshakeError",
      code: "invalid_ticket",
      message: "Rejected",
    });
    expect(refusedTransport.closeCalls).toBe(1);
    expect(refusedTransport.sent).toEqual([
      JSON.stringify({ type: "tunnel_hello", ticket: "bad-ticket" }),
    ]);

    const timedOut = openTunnelWireConnection({
      target: "tcp://127.0.0.1:6767",
      ticket: "slow-ticket",
      timeoutMs: 5,
    });
    await expect(timedOut).rejects.toThrow("Timed out connecting tunnel transport");
    expect(timeoutTransport.closeCalls).toBe(1);
    expect(timeoutTransport.sent).toEqual([]);
    expect(harness.attempts[1]?.timeoutMs).toBe(5);
  });

  it("retries with a fresh transport after failure and completes the next handshake", async () => {
    const harness = createMemoryHarness();
    const { openTunnelWireConnection } = await import("./tunnel-transport.js");
    const failedTransport = harness.enqueueTransport();
    const recoveredTransport = harness.enqueueTransport();

    const failed = openTunnelWireConnection({
      target: "tcp://127.0.0.1:6767",
      ticket: "retry-ticket",
      timeoutMs: 100,
    });
    await Promise.resolve();
    failedTransport.emitError({ code: 503, reason: "gateway unavailable" });
    await expect(failed).rejects.toThrow("Tunnel transport failed (503: gateway unavailable)");
    expect(failedTransport.closeCalls).toBe(1);

    const recovered = openReadyConnection(openTunnelWireConnection, recoveredTransport);
    const wire = await recovered;
    expect(harness.attempts).toHaveLength(2);
    expect(harness.attempts[0]?.transport).toBe(failedTransport);
    expect(harness.attempts[1]?.transport).toBe(recoveredTransport);
    expect(recoveredTransport.sent).toEqual([
      JSON.stringify({ type: "tunnel_hello", ticket: "ticket-1" }),
    ]);
    expect(wire.ready.maxFramePayloadBytes).toBe(65_536);

    wire.close();
    expect(recoveredTransport.closeCalls).toBe(1);
  });
});
