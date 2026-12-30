import { describe, expect, it } from "vitest";
import type { RawData } from "ws";
import {
  createLocalTransportManager,
  parseTransportTarget,
  type TransportEndpoint,
  type TransportEventPayload,
  type TransportWebSocket,
} from "./local-transport.js";

class LaneWebSocket implements TransportWebSocket {
  public readyState = 0;
  public readonly sent: Array<string | Buffer> = [];
  public closed = false;
  private openListener: (() => void) | null = null;
  private messageListener: ((data: RawData, isBinary: boolean) => void) | null = null;
  private closeListener: ((code: number, reason?: Buffer | string) => void) | null = null;
  private errorListener: ((error: Error) => void) | null = null;

  public once(event: "open", listener: () => void): void {
    if (event === "open") this.openListener = listener;
  }

  public on(event: "message", listener: (data: RawData, isBinary: boolean) => void): void;
  public on(event: "close", listener: (code: number, reason?: Buffer | string) => void): void;
  public on(event: "error", listener: (error: Error) => void): void;
  public on(
    event: "message" | "close" | "error",
    listener:
      | ((data: RawData, isBinary: boolean) => void)
      | ((code: number, reason?: Buffer | string) => void)
      | ((error: Error) => void),
  ): void {
    if (event === "message") {
      this.messageListener = (data, isBinary) =>
        Reflect.apply(listener, undefined, [data, isBinary]);
    } else if (event === "close") {
      this.closeListener = (code, reason) => Reflect.apply(listener, undefined, [code, reason]);
    } else {
      this.errorListener = (error) => Reflect.apply(listener, undefined, [error]);
    }
  }

  public send(data: string | Buffer, callback: (error?: Error) => void): void {
    this.sent.push(data);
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

  public receive(data: RawData, isBinary: boolean): void {
    this.messageListener?.(data, isBinary);
  }

  public closeFromRemote(code: number, reason: string): void {
    this.readyState = 3;
    this.closeListener?.(code, reason);
  }

  public fail(error: Error): void {
    this.errorListener?.(error);
  }
}

describe("local transport lane I behavior", () => {
  it("normalizes local targets and preserves outbound and inbound bytes after open", async () => {
    expect(
      parseTransportTarget({ transportType: "socket", transportPath: "  /tmp/paseo.sock  " }),
    ).toEqual({
      transportType: "socket",
      transportPath: "/tmp/paseo.sock",
    });
    expect(() => parseTransportTarget({ transportType: "pipe", transportPath: " " })).toThrow(
      "Local transport path is required.",
    );

    const socket = new LaneWebSocket();
    const events: TransportEventPayload[] = [];
    const endpoint: TransportEndpoint = {
      url: "ws://local.test/ws",
      close: () => undefined,
      failureDetail: () => null,
    };
    const manager = createLocalTransportManager({
      resolveEndpoint: async () => endpoint,
      createWebSocket: () => socket,
      scheduleTimeout: () => () => undefined,
      emitEvent: (event) => events.push(event),
    });

    manager.open({
      sessionId: "lane-i-session",
      target: { transportType: "socket", transportPath: "/tmp/paseo.sock" },
    });
    await Promise.resolve();
    await Promise.resolve();
    socket.open();
    await manager.send({ sessionId: "lane-i-session", text: "hello" });
    await manager.send({
      sessionId: "lane-i-session",
      binaryBase64: Buffer.from([1, 2]).toString("base64"),
    });
    socket.receive(Buffer.from("reply"), false);
    socket.receive(new Uint8Array([1, 2, 255]).buffer, true);
    socket.closeFromRemote(1000, "done");

    expect(socket.sent).toEqual(["hello", Buffer.from([1, 2])]);
    expect(events).toEqual([
      { sessionId: "lane-i-session", kind: "open" },
      {
        sessionId: "lane-i-session",
        kind: "message",
        binaryBase64: "cmVwbHk=",
      },
      {
        sessionId: "lane-i-session",
        kind: "message",
        binaryBase64: "AQL/",
      },
      { sessionId: "lane-i-session", kind: "close", code: 1000, reason: "done" },
    ]);
  });

  it("closes all sessions and rejects sends without a payload", async () => {
    const socket = new LaneWebSocket();
    const endpointClosed: string[] = [];
    const manager = createLocalTransportManager({
      resolveEndpoint: async () => ({
        url: "ws://local.test/ws",
        close: () => endpointClosed.push("closed"),
        failureDetail: () => null,
      }),
      createWebSocket: () => socket,
      scheduleTimeout: () => () => undefined,
      emitEvent: () => undefined,
    });

    manager.open({
      sessionId: "lane-i-session",
      target: { transportType: "pipe", transportPath: "./pipe/paseo" },
    });
    await Promise.resolve();
    await Promise.resolve();
    socket.open();

    await expect(manager.send({ sessionId: "lane-i-session" })).rejects.toThrow(
      "Local transport send requires text or binary payload.",
    );
    manager.closeAll();

    expect(socket.closed).toBe(true);
    expect(endpointClosed).toEqual(["closed"]);
  });
});
