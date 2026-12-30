import pino from "pino";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  decodeNetworkTunnelFrame,
  encodeNetworkTunnelFrame,
  NetworkTunnelCloseReason,
} from "@getpaseo/protocol/network-tunnel";
import { TunnelSession, type TunnelSocketLike } from "./tunnel-session.js";

function createSocket() {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const sent: Array<string | Uint8Array | ArrayBuffer> = [];
  const socket: TunnelSocketLike & {
    sent: typeof sent;
    closed: Array<[number | undefined, string | undefined]>;
  } = {
    readyState: 1,
    bufferedAmount: 0,
    sent,
    closed: [],
    send(data) {
      sent.push(data);
    },
    close(code, reason) {
      socket.closed.push([code, reason]);
      socket.readyState = 3;
      for (const listener of (listeners.get("close") ?? []).slice()) listener(code, reason);
    },
    on(event, listener) {
      const entries = listeners.get(event) ?? [];
      entries.push(listener);
      listeners.set(event, entries);
    },
    once(event, listener) {
      this.on(event, listener);
    },
  };
  return {
    socket,
    emit: (event: string, ...args: unknown[]) => {
      for (const listener of (listeners.get(event) ?? []).slice()) listener(...args);
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("offline network tunnel session lifecycle", () => {
  test("opens with a policy-denied destination without dialing and cleans the session", async () => {
    const { socket, emit } = createSocket();
    let closed = 0;
    const session = new TunnelSession({
      ws: socket,
      principalId: "principal",
      logger: pino({ level: "silent" }),
      resolveHost: async () => [{ address: "169.254.169.254", family: 4 }],
      onClose: () => {
        closed += 1;
      },
    });
    expect(JSON.parse(String(socket.sent[0]))).toMatchObject({ type: "tunnel_ready" });

    emit(
      "message",
      encodeNetworkTunnelFrame({ type: "open", streamId: 1, host: "metadata.test", port: 80 }),
      true,
    );
    await new Promise<void>((resolve) => setImmediate(resolve));

    const frames = socket.sent.filter((frame): frame is Uint8Array => frame instanceof Uint8Array);
    expect(frames).toHaveLength(1);
    expect(decodeNetworkTunnelFrame(frames[0]!)).toMatchObject({
      type: "close",
      streamId: 1,
      reason: NetworkTunnelCloseReason.PolicyDenied,
    });
    expect(session.activeStreamCount).toBe(0);
    expect(session.isClosed).toBe(false);
    expect(closed).toBe(0);
    session.close();
    expect(session.isClosed).toBe(true);
    expect(closed).toBe(1);
  });

  test("closes malformed and non-binary frames exactly once", () => {
    const { socket, emit } = createSocket();
    let closed = 0;
    const session = new TunnelSession({
      ws: socket,
      principalId: "principal",
      logger: pino({ level: "silent" }),
      onClose: () => {
        closed += 1;
      },
    });
    emit("message", "not-binary", false);
    session.close(1000, "late close");
    expect(socket.closed).toEqual([[1002, "Expected binary tunnel frame"]]);
    expect(closed).toBe(1);
  });

  test("terminates an idle session and does not repeat cleanup", () => {
    vi.useFakeTimers();
    const { socket } = createSocket();
    let closed = 0;
    const session = new TunnelSession({
      ws: socket,
      principalId: "principal",
      logger: pino({ level: "silent" }),
      idleTimeoutMs: 20,
      idleCheckIntervalMs: 10,
      onClose: () => {
        closed += 1;
      },
    });
    vi.advanceTimersByTime(30);
    session.close(NetworkTunnelCloseReason.Normal, "late close");
    expect(socket.closed).toEqual([[1001, "Tunnel liveness timeout"]]);
    expect(closed).toBe(1);
  });
});
