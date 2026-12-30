import { EventEmitter } from "node:events";
import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";
import {
  DaemonClient,
  type DaemonTransport,
  type DaemonTransportFactory,
} from "./daemon-client.js";
import {
  createRelayE2eeTransportFactory,
  createRelayUpgradeTransportFactory,
  createWebSocketTransportFactory,
  decodeMessageData,
  defaultWebSocketFactory,
  describeTransportClose,
  describeTransportError,
  encodeUtf8String,
  extractRelayMessage,
  normalizeTransportPayload,
} from "./daemon-client-transport.js";
import type { WebSocketLike } from "./daemon-client-transport-types.js";

interface Attempt {
  sent: Array<string | Uint8Array | ArrayBuffer>;
  closeCalls: Array<{ code?: number; reason?: string }>;
  emitOpen(): void;
  emitClose(event?: unknown): void;
  emitError(event?: unknown): void;
  emitMessage(data: unknown): void;
}

function createMemoryTransportFactory(): { factory: DaemonTransportFactory; attempts: Attempt[] } {
  const attempts: Attempt[] = [];
  const factory: DaemonTransportFactory = () => {
    const sent: Array<string | Uint8Array | ArrayBuffer> = [];
    const closeCalls: Array<{ code?: number; reason?: string }> = [];
    const opens = new Set<() => void>();
    const closes = new Set<(event?: unknown) => void>();
    const errors = new Set<(event?: unknown) => void>();
    const messages = new Set<(data: unknown, isBinary: boolean) => void>();
    const transport: DaemonTransport = {
      send: (data) => {
        sent.push(data);
      },
      close: (code, reason) => closeCalls.push({ code, reason }),
      onOpen: (handler) => {
        opens.add(handler);
        return () => opens.delete(handler);
      },
      onClose: (handler) => {
        closes.add(handler);
        return () => closes.delete(handler);
      },
      onError: (handler) => {
        errors.add(handler);
        return () => errors.delete(handler);
      },
      onMessage: (handler) => {
        messages.add(handler);
        return () => messages.delete(handler);
      },
    };
    const attempt: Attempt = {
      sent,
      closeCalls,
      emitOpen: () => {
        for (const handler of opens) handler();
      },
      emitClose: (event) => {
        for (const handler of closes) handler(event);
      },
      emitError: (event) => {
        for (const handler of errors) handler(event);
      },
      emitMessage: (data) => {
        const binary = typeof data !== "string";
        for (const handler of messages) handler(data, binary);
      },
    };
    attempts.push(attempt);
    return transport;
  };
  return { factory, attempts };
}

function sessionMessage(message: Record<string, unknown>): string {
  return JSON.stringify({ type: "session", message });
}

function serverInfo(serverId: string): string {
  return sessionMessage({
    type: "status",
    payload: {
      status: "server_info",
      serverId,
      hostname: null,
      version: null,
      features: { ownedSubscriptions: true, connectedHosts: true },
    },
  });
}

function sentSession(attempt: Attempt, type: string): Record<string, unknown> {
  const frame = attempt.sent
    .filter((data): data is string => typeof data === "string")
    .map((data) => z.record(z.string(), z.unknown()).parse(JSON.parse(data)))
    .find((entry) => {
      const message = entry.message;
      return (
        entry.type === "session" &&
        typeof message === "object" &&
        message !== null &&
        "type" in message &&
        message.type === type
      );
    });
  if (!frame || typeof frame.message !== "object" || frame.message === null) {
    throw new Error(`Missing outbound message ${type}`);
  }
  return z.record(z.string(), z.unknown()).parse(frame.message);
}

const clients: DaemonClient[] = [];
afterEach(async () => {
  for (const client of clients.splice(0).toReversed()) await client.close();
  vi.useRealTimers();
});

async function connectedClient(): Promise<{ client: DaemonClient; attempt: Attempt }> {
  const memory = createMemoryTransportFactory();
  const client = new DaemonClient({
    url: "ws://memory.test/ws",
    clientId: "transport70-client",
    reconnect: { enabled: false },
    transportFactory: memory.factory,
  });
  clients.push(client);
  const connecting = client.connect();
  const attempt = memory.attempts[0];
  if (!attempt) throw new Error("transport was not created");
  attempt.emitOpen();
  attempt.emitMessage(serverInfo("server-transport70"));
  await connecting;
  return { client, attempt };
}

test("transport utility conversions preserve typed-array offsets and binary frame kind", () => {
  const source = new Uint8Array([8, 9, 10, 11]);
  const view = source.subarray(1, 3);
  const normalized = normalizeTransportPayload(view);
  expect(normalized).toEqual(new Uint8Array([9, 10]).buffer);
  expect(extractRelayMessage({ data: view }, true)).toEqual({
    data: new Uint8Array([9, 10]).buffer,
    isBinary: true,
  });
  expect(extractRelayMessage({ data: 42 }, false)).toEqual({ data: "42", isBinary: false });
  expect(decodeMessageData({ toString: () => "object-text" })).toBe("object-text");
  expect(decodeMessageData(null)).toBeNull();
  expect(describeTransportClose(new Error("closed"))).toBe("closed");
  expect(describeTransportClose("bye")).toBe("bye");
  expect(describeTransportClose({ reason: "  reason  " })).toBe("reason");
  expect(describeTransportError("failed")).toBe("failed");
  expect(describeTransportError({ message: "  bad  " })).toBe("bad");
  expect(encodeUtf8String("hé")).toEqual(new Uint8Array([104, 195, 169]));
});

test("websocket transport handles EventTarget listeners, binary messages, and cleanup", () => {
  const listeners = new Map<string, (event: unknown) => void>();
  const ws: WebSocketLike = {
    readyState: 1,
    bufferedAmount: 12,
    binaryType: "blob",
    send: vi.fn(),
    close: vi.fn(),
    addEventListener: (event, listener) => listeners.set(event, listener),
    removeEventListener: (event, listener) => {
      if (listeners.get(event) === listener) listeners.delete(event);
    },
  };
  const transport = createWebSocketTransportFactory(() => ws)({ url: "ws://memory.test" });
  const received: Array<{ data: unknown; binary: boolean }> = [];
  const unsubscribe = transport.onMessage((data, binary) => {
    received.push({ data, binary });
  });
  listeners.get("message")?.({ data: new Uint8Array([1, 2]) });
  expect(received).toEqual([{ data: new Uint8Array([1, 2]).buffer, binary: true }]);
  expect(ws.binaryType).toBe("arraybuffer");
  expect(transport.getBufferedAmount?.()).toBe(12);
  transport.send("ping");
  transport.close(1000, "done");
  expect(ws.send).toHaveBeenCalledWith("ping");
  expect(ws.close).toHaveBeenCalledWith(1000, "done");
  unsubscribe();
  expect(listeners.has("message")).toBe(false);
});

test("websocket transport supports Node-style event emitters and removes handlers", () => {
  const emitter = new EventEmitter();
  const socket: WebSocketLike = {
    readyState: 1,
    bufferedAmount: 0,
    send: vi.fn(),
    close: vi.fn(),
    on: (event, listener) => {
      emitter.on(event, listener);
      return socket;
    },
    off: (event, listener) => {
      emitter.off(event, listener);
      return socket;
    },
  };
  const transport = createWebSocketTransportFactory(() => socket)({ url: "ws://node.test" });
  const opens = vi.fn();
  const unsubscribe = transport.onOpen(opens);
  emitter.emit("open");
  expect(opens).toHaveBeenCalledTimes(1);
  unsubscribe();
  emitter.emit("open");
  expect(opens).toHaveBeenCalledTimes(1);
  const messages = vi.fn();
  transport.onMessage(messages);
  emitter.emit("message", "text", false);
  expect(messages).toHaveBeenCalledWith("text", false);
  transport.close();
  expect(socket.close).toHaveBeenCalledWith(1000, undefined);
});

test("default websocket factory reports unavailable runtimes and forwards protocols", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");
  Reflect.deleteProperty(globalThis, "WebSocket");
  expect(() => defaultWebSocketFactory("ws://missing.test")).toThrow(
    "WebSocket is not available in this runtime",
  );
  class MockWebSocket {
    readyState = 0;
    constructor(
      readonly url: string,
      readonly protocols?: string | string[],
    ) {}
    send(): void {}
    close(): void {}
  }
  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true,
    value: MockWebSocket,
  });
  const socket = defaultWebSocketFactory("ws://mock.test", { protocols: ["paseo"] });
  expect(socket).toMatchObject({ url: "ws://mock.test", protocols: ["paseo"] });
  if (original) Object.defineProperty(globalThis, "WebSocket", original);
  else Reflect.deleteProperty(globalThis, "WebSocket");
});

test("relay transport factory never adds credentials to the relay upgrade", () => {
  const calls: Array<{ url: string; headers?: Record<string, string>; protocols?: string[] }> = [];
  const base: DaemonTransportFactory = (options) => {
    calls.push(options);
    return {
      send: () => {},
      close: () => {},
      onMessage: () => () => {},
      onOpen: () => () => {},
      onClose: () => () => {},
      onError: () => () => {},
    };
  };
  const transport = createRelayUpgradeTransportFactory(base)({
    url: "wss://relay.test/ws",
    headers: { Authorization: "Bearer secret" },
    protocols: ["paseo.secret"],
  });
  expect(transport.send).toBeTypeOf("function");
  transport.send("relay-payload");
  expect(calls).toEqual([{ url: "wss://relay.test/ws" }]);
});

test("encrypted relay transport reports handshake failure and closes with an application code", async () => {
  const memory = createMemoryTransportFactory();
  const warnings: Array<{ message?: string }> = [];
  const transport = createRelayE2eeTransportFactory({
    baseFactory: memory.factory,
    daemonPublicKeyB64: "not-a-valid-public-key",
    logger: { warn: (_obj, message) => warnings.push({ message }) },
  })({ url: "wss://relay.test/ws" });
  const errors: unknown[] = [];
  transport.onError((error) => errors.push(error));
  const attempt = memory.attempts[0];
  if (!attempt) throw new Error("transport was not created");
  attempt.emitOpen();
  await Promise.resolve();
  await Promise.resolve();
  expect(warnings).toEqual([{ message: "relay_e2ee_handshake_failed" }]);
  expect(errors).toHaveLength(1);
  expect(attempt.closeCalls).toContainEqual({ code: 4001, reason: "E2EE handshake failed" });
});

test("daemon client sends a real correlated host RPC and cleans pending requests on close", async () => {
  const { client, attempt } = await connectedClient();
  const pending = client.listHosts();
  const request = sentSession(attempt, "hosts.list.request");
  const requestId = z.string().parse(request.requestId);
  attempt.emitMessage(
    sessionMessage({
      type: "hosts.list.response",
      payload: {
        requestId,
        directory: {
          self: { serverId: "server-transport70", label: "Manager" },
          hosts: [],
          current: { serverId: "server-transport70", registrationId: null, label: "Manager" },
        },
      },
    }),
  );
  await expect(pending).resolves.toEqual({
    self: { serverId: "server-transport70", label: "Manager" },
    hosts: [],
    current: { serverId: "server-transport70", registrationId: null, label: "Manager" },
  });

  const inFlight = client.listTerminals("/workspace");
  attempt.emitClose({ code: 1006, reason: "gone" });
  await expect(inFlight).rejects.toMatchObject({ message: "gone", code: "DAEMON_CONNECTION_LOST" });
  expect(client.getConnectionState().status).toBe("disconnected");
});

test("daemon client terminal RPC preserves request options and resolves captured lines", async () => {
  const { client, attempt } = await connectedClient();
  const pending = client.captureTerminal(
    "term-1",
    { start: 2, end: 7, stripAnsi: true },
    "capture-1",
  );
  const request = sentSession(attempt, "capture_terminal_request");
  expect(request).toEqual({
    type: "capture_terminal_request",
    terminalId: "term-1",
    start: 2,
    end: 7,
    stripAnsi: true,
    requestId: "capture-1",
  });
  attempt.emitMessage(
    sessionMessage({
      type: "capture_terminal_response",
      payload: {
        requestId: "capture-1",
        terminalId: "term-1",
        lines: ["first", "second"],
        totalLines: 2,
      },
    }),
  );
  await expect(pending).resolves.toEqual({
    requestId: "capture-1",
    terminalId: "term-1",
    lines: ["first", "second"],
    totalLines: 2,
  });
});

test("daemon client rejects unsupported system jobs before using the transport", async () => {
  const { client, attempt } = await connectedClient();
  await expect(
    client.startLocalJob({ scope: "system", command: "echo", args: ["no"] }),
  ).rejects.toMatchObject({ code: "unsupported_capability" });
  expect(attempt.sent.filter((data) => typeof data === "string")).toHaveLength(1);
});
