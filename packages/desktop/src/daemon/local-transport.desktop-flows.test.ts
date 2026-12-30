import { describe, expect, it } from "vitest";
import type { RawData } from "ws";
import {
  createLocalTransportManager,
  LOCAL_TRANSPORT_SETUP_TIMEOUT_MS,
  type TransportEndpoint,
  type TransportEventPayload,
  type TransportWebSocket,
} from "./local-transport.js";

interface ScheduledTimeout {
  callback: () => void;
  delayMs: number;
  cancelled: boolean;
}

class FakeWebSocket implements TransportWebSocket {
  public readyState = 0;
  public readonly sent: Array<string | Buffer> = [];
  public terminateCalls = 0;
  public closeCalls = 0;
  public sendError: Error | null = null;
  private openListener: (() => void) | null = null;
  private messageListener: ((data: RawData, isBinary: boolean) => void) | null = null;
  private closeListener: ((code: number, reason?: Buffer | string) => void) | null = null;
  private errorListener: ((error: Error) => void) | null = null;

  public once(event: "open", listener: () => void): void {
    if (event === "open") this.openListener = listener;
  }

  public on(
    event: "message" | "close" | "error",
    listener:
      | ((data: RawData, isBinary: boolean) => void)
      | ((code: number, reason?: Buffer | string) => void)
      | ((error: Error) => void),
  ): void {
    if (event === "message") {
      this.messageListener = (data, isBinary) => {
        Reflect.apply(listener, undefined, [data, isBinary]);
      };
    } else if (event === "close") {
      this.closeListener = (code, reason) => {
        Reflect.apply(listener, undefined, [code, reason]);
      };
    } else {
      this.errorListener = (error) => {
        Reflect.apply(listener, undefined, [error]);
      };
    }
  }

  public send(data: string | Buffer, callback: (error?: Error) => void): void {
    this.sent.push(data);
    callback(this.sendError ?? undefined);
  }

  public close(): void {
    this.closeCalls += 1;
    this.readyState = 3;
  }

  public terminate(): void {
    this.terminateCalls += 1;
    this.readyState = 3;
  }

  public emitOpen(): void {
    this.readyState = 1;
    this.openListener?.();
  }

  public emitMessage(data: RawData, isBinary: boolean): void {
    this.messageListener?.(data, isBinary);
  }

  public emitClose(code: number, reason?: Buffer | string): void {
    this.readyState = 3;
    this.closeListener?.(code, reason);
  }

  public emitError(error: Error): void {
    this.errorListener?.(error);
  }
}

function createEndpoint(detail: string | null = null): TransportEndpoint & { closeCalls: number } {
  let closeCalls = 0;
  return {
    url: "ws://local-daemon.test/ws",
    close: () => {
      closeCalls += 1;
    },
    failureDetail: () => detail,
    get closeCalls() {
      return closeCalls;
    },
  };
}

function createHarness(
  endpoints: Array<TransportEndpoint>,
  sockets: Array<FakeWebSocket>,
): {
  events: TransportEventPayload[];
  manager: ReturnType<typeof createLocalTransportManager>;
  scheduled: ScheduledTimeout[];
  urls: string[];
} {
  const events: TransportEventPayload[] = [];
  const scheduled: ScheduledTimeout[] = [];
  const urls: string[] = [];
  const manager = createLocalTransportManager({
    resolveEndpoint: async () => {
      const endpoint = endpoints.shift();
      if (!endpoint) throw new Error("No endpoint fixture available");
      return endpoint;
    },
    createWebSocket: (url) => {
      urls.push(url);
      const socket = sockets.shift();
      if (!socket) throw new Error("No WebSocket fixture available");
      return socket;
    },
    scheduleTimeout: (callback, delayMs) => {
      const entry: ScheduledTimeout = { callback, delayMs, cancelled: false };
      scheduled.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
    emitEvent: (event) => events.push(event),
  });
  return { events, manager, scheduled, urls };
}

async function settleConnection(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("local transport behavioral flows", () => {
  it("opens a local socket session and cancels its setup deadline after WebSocket open", async () => {
    const endpoint = createEndpoint();
    const socket = new FakeWebSocket();
    const harness = createHarness([endpoint], [socket]);

    harness.manager.open({
      sessionId: "socket-session",
      target: { transportType: "socket", transportPath: "/tmp/paseo.sock" },
    });
    await settleConnection();
    socket.emitOpen();

    expect(harness.urls).toEqual([endpoint.url]);
    expect(harness.scheduled[0]).toMatchObject({
      delayMs: LOCAL_TRANSPORT_SETUP_TIMEOUT_MS,
      cancelled: true,
    });
    expect(harness.events).toEqual([{ sessionId: "socket-session", kind: "open" }]);
  });

  it("forwards text and binary messages with their wire representation", async () => {
    const endpoint = createEndpoint();
    const socket = new FakeWebSocket();
    const harness = createHarness([endpoint], [socket]);
    harness.manager.open({
      sessionId: "message-session",
      target: { transportType: "pipe", transportPath: "./pipe/paseo" },
    });
    await settleConnection();
    socket.emitOpen();

    socket.emitMessage([Buffer.from("hello")], false);
    socket.emitMessage(Buffer.from([0, 255, 4]), true);

    expect(harness.events).toEqual([
      { sessionId: "message-session", kind: "open" },
      { sessionId: "message-session", kind: "message", text: "hello" },
      { sessionId: "message-session", kind: "message", binaryBase64: "AP8E" },
    ]);
  });

  it("sends text and decoded binary payloads only after the session opens", async () => {
    const endpoint = createEndpoint();
    const socket = new FakeWebSocket();
    const harness = createHarness([endpoint], [socket]);
    harness.manager.open({
      sessionId: "send-session",
      target: { transportType: "socket", transportPath: "/tmp/paseo.sock" },
    });
    await settleConnection();

    await expect(
      harness.manager.send({ sessionId: "send-session", text: "early" }),
    ).rejects.toThrow("Local transport session is not open yet.");
    socket.emitOpen();
    await harness.manager.send({ sessionId: "send-session", text: "hello" });
    await harness.manager.send({ sessionId: "send-session", binaryBase64: "AP8E" });

    expect(socket.sent).toEqual(["hello", Buffer.from([0, 255, 4])]);
  });

  it("reports missing payloads and write failures without losing the session", async () => {
    const endpoint = createEndpoint();
    const socket = new FakeWebSocket();
    const harness = createHarness([endpoint], [socket]);
    harness.manager.open({
      sessionId: "write-session",
      target: { transportType: "socket", transportPath: "/tmp/paseo.sock" },
    });
    await settleConnection();
    socket.emitOpen();

    await expect(harness.manager.send({ sessionId: "write-session" })).rejects.toThrow(
      "Local transport send requires text or binary payload.",
    );
    socket.sendError = new Error("peer rejected write");
    await expect(
      harness.manager.send({ sessionId: "write-session", text: "will fail" }),
    ).rejects.toThrow("Local transport write failed: peer rejected write");

    socket.sendError = null;
    await expect(harness.manager.send({ sessionId: "write-session", text: "retry" })).resolves.toBe(
      undefined,
    );
    expect(socket.sent).toEqual(["will fail", "retry"]);
  });

  it("surfaces a resolved-endpoint failure and releases the session for retry", async () => {
    const harness = createHarness([], []);
    const manager = createLocalTransportManager({
      resolveEndpoint: async () => {
        throw new Error("socket unavailable");
      },
      createWebSocket: () => new FakeWebSocket(),
      scheduleTimeout: (callback, delayMs) => {
        const entry: ScheduledTimeout = { callback, delayMs, cancelled: false };
        return () => {
          entry.cancelled = true;
        };
      },
      emitEvent: (event) => harness.events.push(event),
    });

    manager.open({
      sessionId: "retry-session",
      target: { transportType: "socket", transportPath: "/tmp/paseo.sock" },
    });
    await settleConnection();

    expect(harness.events).toEqual([
      {
        sessionId: "retry-session",
        kind: "error",
        error: "Failed to connect to local daemon socket: socket unavailable",
      },
    ]);
    expect(() =>
      manager.open({
        sessionId: "retry-session",
        target: { transportType: "socket", transportPath: "/tmp/paseo.sock" },
      }),
    ).not.toThrow();
  });

  it("includes endpoint diagnostics when a socket closes during setup", async () => {
    const endpoint = createEndpoint("daemon refused the connection");
    const socket = new FakeWebSocket();
    const harness = createHarness([endpoint], [socket]);
    harness.manager.open({
      sessionId: "closing-session",
      target: { transportType: "ssh", host: "build-box" },
    });
    await settleConnection();
    socket.emitClose(1006, "abnormal");

    expect(harness.events).toEqual([
      {
        sessionId: "closing-session",
        kind: "error",
        error:
          "Remote SSH host build-box closed before the session became ready: daemon refused the connection.",
      },
    ]);
    expect(endpoint.closeCalls).toBe(1);
  });

  it("emits close and error events after an open session, then closes all remaining sessions once", async () => {
    const firstEndpoint = createEndpoint();
    const secondEndpoint = createEndpoint();
    const firstSocket = new FakeWebSocket();
    const secondSocket = new FakeWebSocket();
    const harness = createHarness([firstEndpoint, secondEndpoint], [firstSocket, secondSocket]);

    harness.manager.open({
      sessionId: "first-session",
      target: { transportType: "socket", transportPath: "/tmp/one.sock" },
    });
    harness.manager.open({
      sessionId: "second-session",
      target: { transportType: "socket", transportPath: "/tmp/two.sock" },
    });
    await settleConnection();
    firstSocket.emitOpen();
    secondSocket.emitOpen();
    firstSocket.emitError(new Error("daemon stream failed"));
    firstSocket.emitClose(1001, Buffer.from("going away"));
    harness.manager.closeAll();
    harness.manager.closeAll();

    expect(harness.events).toEqual([
      { sessionId: "first-session", kind: "open" },
      { sessionId: "second-session", kind: "open" },
      { sessionId: "first-session", kind: "error", error: "daemon stream failed" },
      { sessionId: "first-session", kind: "close", code: 1001, reason: "going away" },
    ]);
    expect(firstEndpoint.closeCalls).toBe(1);
    expect(secondEndpoint.closeCalls).toBe(1);
    expect(firstSocket.closeCalls).toBe(0);
    expect(secondSocket.closeCalls).toBe(1);
  });
});
