import { describe, expect, it } from "vitest";
import type { RawData } from "ws";
import {
  createLocalTransportManager,
  parseTransportTarget,
  type TransportEndpoint,
  type TransportEventPayload,
  type TransportWebSocket,
} from "./local-transport.js";

class LaneSocket implements TransportWebSocket {
  public readyState = 0;
  public closed = false;
  private openListener: (() => void) | null = null;
  private errorListener: ((error: Error) => void) | null = null;
  private closeListener: ((code: number, reason?: Buffer | string) => void) | null = null;

  public once(event: "open", listener: () => void): void {
    if (event === "open") this.openListener = listener;
  }
  public on(event: "message", _listener: (data: RawData, isBinary: boolean) => void): void;
  public on(event: "close", listener: (code: number, reason?: Buffer | string) => void): void;
  public on(event: "error", listener: (error: Error) => void): void;
  public on(
    event: "message" | "close" | "error",
    listener:
      | ((data: RawData, isBinary: boolean) => void)
      | ((code: number, reason?: Buffer | string) => void)
      | ((error: Error) => void),
  ): void {
    if (event === "close") {
      this.closeListener = (code, reason) => Reflect.apply(listener, undefined, [code, reason]);
    } else if (event === "error") {
      this.errorListener = (error) => Reflect.apply(listener, undefined, [error]);
    }
  }
  public send(_data: string | Buffer, callback: (error?: Error) => void): void {
    callback();
  }
  public close(): void {
    this.closed = true;
    this.readyState = 3;
  }
  public terminate(): void {
    this.closed = true;
    this.readyState = 3;
  }
  public open(): void {
    this.readyState = 1;
    this.openListener?.();
  }
  public fail(error: Error): void {
    this.errorListener?.(error);
  }
  public closeFromRemote(code: number, reason: string): void {
    this.readyState = 3;
    this.closeListener?.(code, reason);
  }
}

function managerHarness(input: {
  resolveEndpoint: (target: {
    transportType: "socket";
    transportPath: string;
  }) => Promise<TransportEndpoint>;
  socket?: LaneSocket;
}) {
  const events: TransportEventPayload[] = [];
  const socket = input.socket ?? new LaneSocket();
  const manager = createLocalTransportManager({
    resolveEndpoint: input.resolveEndpoint,
    createWebSocket: () => socket,
    scheduleTimeout: () => () => undefined,
    emitEvent: (event) => events.push(event),
  });
  return { events, manager, socket };
}

describe("local transport lane I-i behavior", () => {
  it("rejects malformed targets and duplicate session IDs before opening resources", () => {
    expect(() => parseTransportTarget(null)).toThrow("Desktop transport target must be an object.");
    expect(() => parseTransportTarget({ transportType: "unknown" })).toThrow(
      "Unsupported desktop transport type.",
    );

    const harness = managerHarness({
      resolveEndpoint: async () => ({
        url: "ws://local.test/ws",
        close: () => {},
        failureDetail: () => null,
      }),
    });
    harness.manager.open({
      sessionId: "duplicate",
      target: { transportType: "socket", transportPath: "/tmp/paseo.sock" },
    });

    expect(() =>
      harness.manager.open({
        sessionId: "duplicate",
        target: { transportType: "socket", transportPath: "/tmp/paseo.sock" },
      }),
    ).toThrow("Local transport session already exists: duplicate");
  });

  it("emits a descriptive error and releases the session when endpoint resolution fails", async () => {
    const endpointError = new Error("socket unavailable");
    const harness = managerHarness({ resolveEndpoint: async () => Promise.reject(endpointError) });

    harness.manager.open({
      sessionId: "failed-open",
      target: { transportType: "socket", transportPath: "/tmp/paseo.sock" },
    });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.events).toEqual([
      {
        sessionId: "failed-open",
        kind: "error",
        error: "Failed to connect to local daemon socket: socket unavailable",
      },
    ]);
    await expect(harness.manager.send({ sessionId: "failed-open", text: "retry" })).rejects.toThrow(
      "Local transport session not found: failed-open",
    );
  });

  it("emits live socket errors and closes endpoint resources exactly once", async () => {
    const endpointClosures: string[] = [];
    const harness = managerHarness({
      resolveEndpoint: async () => ({
        url: "ws://local.test/ws",
        close: () => endpointClosures.push("closed"),
        failureDetail: () => null,
      }),
    });

    harness.manager.open({
      sessionId: "live-session",
      target: { transportType: "socket", transportPath: "/tmp/paseo.sock" },
    });
    await Promise.resolve();
    await Promise.resolve();
    harness.socket.open();
    harness.socket.fail(new Error("socket reset"));
    harness.manager.close("live-session");
    harness.manager.close("live-session");

    expect(harness.events).toEqual([
      { sessionId: "live-session", kind: "open" },
      { sessionId: "live-session", kind: "error", error: "socket reset" },
    ]);
    expect(endpointClosures).toEqual(["closed"]);
    expect(harness.socket.closed).toBe(true);
  });
});
