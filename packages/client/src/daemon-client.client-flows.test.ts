import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";
import {
  DaemonClient,
  type DaemonTransport,
  type DaemonTransportFactory,
} from "./daemon-client.js";
import { createHostChannelTransport } from "./hosts/index.js";
import { createHostClient, HostTransportBudget, parseHostTarget } from "./node/index.js";
import { encodeHostRouteFrame } from "@getpaseo/protocol/binary-frames/index";

type WireData = string | Uint8Array | ArrayBuffer;

interface OutboundEnvelope {
  type: string;
  message?: Record<string, unknown>;
  clientId?: string;
  clientType?: string;
  protocolVersion?: number;
}

const outboundEnvelopeSchema = z
  .object({
    type: z.string(),
    message: z.record(z.string(), z.unknown()).optional(),
    clientId: z.string().optional(),
    clientType: z.string().optional(),
    protocolVersion: z.number().optional(),
  })
  .passthrough();

interface MemoryAttempt {
  transport: DaemonTransport;
  sent: WireData[];
  closeCalls: Array<{ code?: number; reason?: string }>;
  emitOpen(): void;
  emitClose(event?: unknown): void;
  emitError(event?: unknown): void;
  emitMessage(data: unknown): void;
}

function createMemoryTransportFactory(): {
  factory: DaemonTransportFactory;
  attempts: MemoryAttempt[];
} {
  const attempts: MemoryAttempt[] = [];
  const factory: DaemonTransportFactory = () => {
    const sent: WireData[] = [];
    const closeCalls: Array<{ code?: number; reason?: string }> = [];
    const opens = new Set<() => void>();
    const closes = new Set<(event?: unknown) => void>();
    const errors = new Set<(event?: unknown) => void>();
    const messages = new Set<(data: unknown, isBinary: boolean) => void>();
    const transport: DaemonTransport = {
      send(data) {
        sent.push(data);
      },
      close(code, reason) {
        closeCalls.push({ ...(code === undefined ? {} : { code }), ...(reason ? { reason } : {}) });
      },
      onOpen(handler) {
        opens.add(handler);
        return () => opens.delete(handler);
      },
      onClose(handler) {
        closes.add(handler);
        return () => closes.delete(handler);
      },
      onError(handler) {
        errors.add(handler);
        return () => errors.delete(handler);
      },
      onMessage(handler) {
        messages.add(handler);
        return () => messages.delete(handler);
      },
    };
    const attempt: MemoryAttempt = {
      transport,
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
        const isBinary = typeof data !== "string";
        for (const handler of messages) handler(data, isBinary);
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

function outboundFrames(attempt: MemoryAttempt): OutboundEnvelope[] {
  return attempt.sent
    .filter((data): data is string => typeof data === "string")
    .map((data) => outboundEnvelopeSchema.parse(JSON.parse(data)));
}

function outboundMessage(attempt: MemoryAttempt, type: string): Record<string, unknown> {
  const frame = outboundFrames(attempt).find(
    (entry) => entry.type === "session" && entry.message?.type === type,
  );
  if (!frame?.message) {
    throw new Error(`No outbound session message of type ${type}`);
  }
  return frame.message;
}

function serverInfoMessage(
  serverId: string,
  features: Record<string, boolean> = { ownedSubscriptions: true },
): string {
  return sessionMessage({
    type: "status",
    payload: {
      status: "server_info",
      serverId,
      hostname: null,
      version: null,
      features,
    },
  });
}

async function connectWithServerInfo(
  client: DaemonClient,
  attempts: MemoryAttempt[],
  serverId = "srv_test",
  features: Record<string, boolean> = { ownedSubscriptions: true },
): Promise<void> {
  const connecting = client.connect();
  const attempt = attempts.at(-1);
  if (!attempt) throw new Error("Connection did not create a transport attempt");
  attempt.emitOpen();
  attempt.emitMessage(serverInfoMessage(serverId, features));
  await connecting;
}

const clients: DaemonClient[] = [];

function createClient(
  factory: DaemonTransportFactory,
  options: {
    reconnect?: { enabled?: boolean; baseDelayMs?: number; maxDelayMs?: number };
    connectTimeoutMs?: number;
  } = {},
): DaemonClient {
  const client = new DaemonClient({
    url: "ws://memory.test/ws",
    clientId: "client-flow-test",
    reconnect: { enabled: false, ...options.reconnect },
    ...(options.connectTimeoutMs === undefined
      ? {}
      : { connectTimeoutMs: options.connectTimeoutMs }),
    transportFactory: factory,
  });
  clients.push(client);
  return client;
}

const noteList = {
  noteId: "note-1",
  projectId: "project-1",
  projectName: "Project One",
  title: "A note",
  text: "Remember this",
  comment: null,
  source: { workspaceId: null, agentId: null },
  createdAt: "2026-12-28T00:00:00.000Z",
  updatedAt: "2026-12-28T00:00:00.000Z",
};

const hostDirectory = {
  self: { serverId: "manager", label: "Manager" },
  hosts: [],
  current: { serverId: "manager", registrationId: null, label: "Manager" },
};

afterEach(async () => {
  for (const client of clients.splice(0).toReversed()) await client.close();
  vi.useRealTimers();
});

test("rejects a client with an empty identity before creating a transport", () => {
  const memory = createMemoryTransportFactory();

  expect(
    () =>
      new DaemonClient({
        url: "ws://memory.test/ws",
        clientId: "   ",
        transportFactory: memory.factory,
      }),
  ).toThrow("Daemon client requires a non-empty clientId");
  expect(memory.attempts).toEqual([]);
});

test("deduplicates concurrent connects and completes the hello handshake once", async () => {
  const memory = createMemoryTransportFactory();
  const client = createClient(memory.factory);

  const first = client.connect();
  const second = client.connect();
  expect(memory.attempts).toHaveLength(1);

  const attempt = memory.attempts[0];
  attempt.emitOpen();
  const hello = outboundFrames(attempt).find((frame) => frame.type === "hello");
  expect(hello).toEqual(
    expect.objectContaining({
      type: "hello",
      clientId: "client-flow-test",
      clientType: "cli",
      protocolVersion: 1,
    }),
  );

  attempt.emitMessage(serverInfoMessage("srv_handshake"));
  await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
  expect(client.getConnectionState()).toEqual({ status: "connected" });
  expect(client.isConnected).toBe(true);
  expect(client.isConnecting).toBe(false);
});

test("reports idle, connecting, and connected states to status subscribers", async () => {
  const memory = createMemoryTransportFactory();
  const client = createClient(memory.factory);
  const states: Array<ReturnType<DaemonClient["getConnectionState"]>> = [];
  const unsubscribe = client.subscribeConnectionStatus((state) => states.push(state));

  const connecting = client.connect();
  expect(states).toEqual([{ status: "idle" }, { status: "connecting", attempt: 0 }]);
  memory.attempts[0].emitOpen();
  memory.attempts[0].emitMessage(serverInfoMessage("srv_states"));
  await connecting;
  unsubscribe();

  expect(states).toEqual([
    { status: "idle" },
    { status: "connecting", attempt: 0 },
    { status: "connected" },
  ]);
});

test("dispatches raw and typed messages, then removes both subscriptions", async () => {
  const memory = createMemoryTransportFactory();
  const client = createClient(memory.factory);
  await connectWithServerInfo(client, memory.attempts);

  const raw: Record<string, unknown>[] = [];
  const typed: Record<string, unknown>[] = [];
  const unsubscribeRaw = client.subscribeRawMessages((message) => raw.push(message));
  const unsubscribeTyped = client.on("status", (message) => typed.push(message.payload));
  const status = serverInfoMessage("srv_message_1");
  memory.attempts[0].emitMessage(status);
  unsubscribeRaw();
  unsubscribeTyped();
  memory.attempts[0].emitMessage(serverInfoMessage("srv_message_2"));

  expect(raw).toHaveLength(1);
  expect(raw[0]).toMatchObject({ type: "status", payload: { serverId: "srv_message_1" } });
  expect(typed).toEqual([
    {
      status: "server_info",
      serverId: "srv_message_1",
      hostname: null,
      version: null,
      features: { ownedSubscriptions: true },
    },
  ]);
});

test("resolves a correlated request only for its request id", async () => {
  const memory = createMemoryTransportFactory();
  const client = createClient(memory.factory);
  await connectWithServerInfo(client, memory.attempts);

  const pending = client.listNotes({ requestId: "notes-request-1" });
  expect(outboundMessage(memory.attempts[0], "notes.list.request")).toEqual({
    type: "notes.list.request",
    requestId: "notes-request-1",
  });
  memory.attempts[0].emitMessage(
    sessionMessage({
      type: "notes.list.response",
      payload: { requestId: "other-request", notes: [] },
    }),
  );
  memory.attempts[0].emitMessage(
    sessionMessage({
      type: "notes.list.response",
      payload: { requestId: "notes-request-1", notes: [noteList] },
    }),
  );

  await expect(pending).resolves.toEqual([noteList]);
});

test("turns a daemon rpc error into a request-scoped error with server metadata", async () => {
  const memory = createMemoryTransportFactory();
  const client = createClient(memory.factory);
  await connectWithServerInfo(client, memory.attempts, "srv_rpc");

  const pending = client.listNotes({ requestId: "notes-error-1" });
  memory.attempts[0].emitMessage(
    sessionMessage({
      type: "rpc_error",
      payload: {
        requestId: "notes-error-1",
        requestType: "notes.list.request",
        error: "storage unavailable",
        code: "storage_error",
      },
    }),
  );

  await expect(pending).rejects.toMatchObject({
    name: "DaemonRpcError",
    requestId: "notes-error-1",
    requestType: "notes.list.request",
    code: "storage_error",
    serverId: "srv_rpc",
    userMessage: "storage unavailable",
    message: "storage unavailable requestType=notes.list.request code=storage_error",
  });
});

test("rejects a correlated waiter when the response fails wire validation", async () => {
  const memory = createMemoryTransportFactory();
  const client = createClient(memory.factory);
  await connectWithServerInfo(client, memory.attempts);

  const pending = client.listNotes({ requestId: "notes-invalid-1" });
  memory.attempts[0].emitMessage(
    sessionMessage({
      type: "notes.list.response",
      payload: { requestId: "notes-invalid-1", notes: "not-an-array" },
    }),
  );

  await expect(pending).rejects.toMatchObject({
    name: "DaemonProtocolError",
    requestId: "notes-invalid-1",
    responseType: "notes.list.response",
    code: "invalid_response",
    message: "Response validation failed for notes.list.response",
  });
});

test("rejects an in-flight request as an unknown outcome when the transport closes", async () => {
  const memory = createMemoryTransportFactory();
  const client = createClient(memory.factory);
  await connectWithServerInfo(client, memory.attempts);

  const pending = client.listNotes({ requestId: "notes-close-1" });
  memory.attempts[0].emitClose({ code: 1006, reason: "network lost" });

  await expect(pending).rejects.toMatchObject({
    name: "DaemonConnectionError",
    code: "DAEMON_CONNECTION_LOST",
    outcome: "unknown",
    message: "network lost",
    serverId: "srv_test",
  });
  expect(client.getConnectionState()).toMatchObject({
    status: "disconnected",
    reason: "network lost",
  });
});

test("queues a request during connection and flushes it after server info arrives", async () => {
  const memory = createMemoryTransportFactory();
  const client = createClient(memory.factory);
  const connecting = client.connect();
  const pending = client.listNotes({ requestId: "notes-queued-1" });
  const attempt = memory.attempts[0];

  expect(outboundFrames(attempt).filter((frame) => frame.type === "session")).toEqual([]);
  attempt.emitOpen();
  attempt.emitMessage(serverInfoMessage("srv_queue"));
  await connecting;
  expect(outboundMessage(attempt, "notes.list.request")).toEqual({
    type: "notes.list.request",
    requestId: "notes-queued-1",
  });
  attempt.emitMessage(
    sessionMessage({
      type: "notes.list.response",
      payload: { requestId: "notes-queued-1", notes: [] },
    }),
  );

  await expect(pending).resolves.toEqual([]);
});

test("fails a request immediately while disconnected instead of leaving a waiter behind", async () => {
  const memory = createMemoryTransportFactory();
  const client = createClient(memory.factory);

  await expect(client.listNotes({ requestId: "offline-request" })).rejects.toMatchObject({
    name: "DaemonConnectionError",
    code: "DAEMON_CONNECTION_LOST",
    message: "Transport not connected",
  });
  expect(memory.attempts).toEqual([]);
});

test("times out a connection attempt and leaves the client disconnected", async () => {
  vi.useFakeTimers();
  const memory = createMemoryTransportFactory();
  const client = createClient(memory.factory, { connectTimeoutMs: 40 });
  const connecting = client.connect();
  const timeoutExpectation = expect(connecting).rejects.toThrow("Connection timed out");

  await vi.advanceTimersByTimeAsync(40);
  await timeoutExpectation;
  expect(client.getConnectionState()).toMatchObject({
    status: "disconnected",
    reason: "Connection timed out",
  });
  expect(memory.attempts[0].closeCalls).toEqual([{ code: 1001, reason: "Connection timed out" }]);
});

test("retries after a close and accepts the replacement transport", async () => {
  vi.useFakeTimers();
  const memory = createMemoryTransportFactory();
  const client = createClient(memory.factory, {
    reconnect: { enabled: true, baseDelayMs: 25, maxDelayMs: 25 },
  });
  await connectWithServerInfo(client, memory.attempts, "srv_first");
  memory.attempts[0].emitClose({ code: 1006, reason: "temporary outage" });
  expect(client.getConnectionState()).toMatchObject({
    status: "disconnected",
    reason: "temporary outage",
  });

  await vi.advanceTimersByTimeAsync(24);
  expect(memory.attempts).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(memory.attempts).toHaveLength(2);
  await connectWithServerInfo(client, memory.attempts, "srv_second");

  expect(client.getConnectionState()).toEqual({ status: "connected" });
  expect(memory.attempts[0].closeCalls).toEqual([{ code: 1001, reason: "Reconnecting" }]);
});

test("does not arm a retry when reconnect is disabled", async () => {
  vi.useFakeTimers();
  const memory = createMemoryTransportFactory();
  const client = createClient(memory.factory, { reconnect: { enabled: false } });
  await connectWithServerInfo(client, memory.attempts);
  memory.attempts[0].emitClose({ code: 1000, reason: "server stopped" });

  await vi.advanceTimersByTimeAsync(10_000);
  expect(memory.attempts).toHaveLength(1);
  expect(client.getConnectionState()).toMatchObject({
    status: "disconnected",
    reason: "server stopped",
  });
});

test("gates connected-host operations before sending an rpc on unsupported daemons", async () => {
  const memory = createMemoryTransportFactory();
  const client = createClient(memory.factory);
  await connectWithServerInfo(client, memory.attempts, "srv_no_hosts", {
    ownedSubscriptions: true,
    connectedHosts: false,
  });

  await expect(client.listHosts()).rejects.toMatchObject({
    message: "Update the managing daemon to use connected hosts",
    code: "unsupported_capability",
  });
  expect(outboundFrames(memory.attempts[0]).filter((frame) => frame.type === "session")).toEqual(
    [],
  );
});

test("lists connected hosts through the correlated hosts rpc", async () => {
  const memory = createMemoryTransportFactory();
  const client = createClient(memory.factory);
  await connectWithServerInfo(client, memory.attempts, "manager", {
    ownedSubscriptions: true,
    connectedHosts: true,
  });

  const pending = client.listHosts();
  const request = outboundMessage(memory.attempts[0], "hosts.list.request");
  expect(request).toEqual({ type: "hosts.list.request", requestId: request.requestId });
  const requestId = z.string().parse(request.requestId);
  memory.attempts[0].emitMessage(
    sessionMessage({
      type: "hosts.list.response",
      payload: { requestId, directory: hostDirectory },
    }),
  );

  await expect(pending).resolves.toEqual(hostDirectory);
});

test("routes text and binary host frames and closes the route exactly once", async () => {
  const memory = createMemoryTransportFactory();
  const origin = createClient(memory.factory);
  await connectWithServerInfo(origin, memory.attempts, "manager", {
    ownedSubscriptions: true,
    connectedHosts: true,
  });

  const channel = createHostChannelTransport(
    origin,
    "host-1",
    "scope-1",
    "route-1",
  )({
    url: "ws://routed-host/ws",
  });
  const opens: string[] = [];
  const closes: unknown[] = [];
  const received: Array<{ data: unknown; binary: boolean }> = [];
  channel.onOpen(() => opens.push("open"));
  channel.onClose((event) => closes.push(event));
  channel.onMessage((data, binary) => {
    received.push({ data, binary });
  });
  await Promise.resolve();

  expect(opens).toEqual(["open"]);
  channel.send("command");
  expect(outboundMessage(memory.attempts[0], "hosts.route.frame.request")).toEqual({
    type: "hosts.route.frame.request",
    routeId: "route-1",
    data: "command",
    binary: false,
  });
  memory.attempts[0].emitMessage(
    sessionMessage({
      type: "hosts.route.frame",
      payload: { subscriptionId: "route-1", data: "reply", binary: false },
    }),
  );
  memory.attempts[0].emitMessage(encodeHostRouteFrame("route-1", new Uint8Array([4, 5, 6])));
  expect(received).toEqual([
    { data: "reply", binary: false },
    { data: new Uint8Array([4, 5, 6]), binary: true },
  ]);

  channel.close();
  channel.close();
  expect(closes).toEqual([undefined]);
  expect(outboundMessage(memory.attempts[0], "hosts.route.close.request")).toEqual({
    type: "hosts.route.close.request",
    routeId: "route-1",
  });
  expect(() => channel.send("after-close")).toThrow("Host host-1 is offline");
});

test("propagates a routed-host close as one error and one cleanup event", async () => {
  const memory = createMemoryTransportFactory();
  const origin = createClient(memory.factory);
  await connectWithServerInfo(origin, memory.attempts, "manager", {
    ownedSubscriptions: true,
    connectedHosts: true,
  });
  const channel = createHostChannelTransport(
    origin,
    "host-2",
    "scope-2",
    "route-2",
  )({
    url: "ws://routed-host/ws",
  });
  const errors: unknown[] = [];
  const closes: unknown[] = [];
  channel.onError((error) => errors.push(error));
  channel.onClose((event) => closes.push(event));
  await Promise.resolve();

  memory.attempts[0].emitMessage(
    sessionMessage({
      type: "hosts.route.closed",
      payload: { subscriptionId: "route-2", code: "host_offline", message: "Host went offline" },
    }),
  );

  expect(errors).toHaveLength(1);
  expect(errors[0]).toMatchObject({
    name: "Error",
    message: "Host went offline",
    code: "host_offline",
    serverId: "host-2",
  });
  expect(closes).toEqual(errors);
  expect(() => channel.send("after-route-close")).toThrow("Host host-2 is offline");
});

test("keeps host transport buffering within its byte budget and releases reservations once", () => {
  const budget = new HostTransportBudget(8);
  const first = budget.reserve(5);
  expect(budget.bufferedBytes).toBe(5);
  expect(() => budget.assertCapacity(4)).toThrow("Connected host buffer limit reached");
  first();
  first();
  expect(budget.bufferedBytes).toBe(0);
  const second = budget.reserve(8);
  expect(budget.bufferedBytes).toBe(8);
  second();
  expect(budget.bufferedBytes).toBe(0);
});

test("normalizes node host targets and constructs a disconnected host client without dialing", async () => {
  expect(parseHostTarget("ws://example.test:6767/ws")).toEqual({
    kind: "socket",
    url: "ws://example.test:6767/ws",
    description: "ws://example.test:6767",
  });
  const client = createHostClient("ws://example.test:6767/ws", {
    clientId: "node-client",
    reconnect: { enabled: false },
  });
  expect(client.getConnectionState()).toEqual({ status: "idle" });
  await client.close();
  expect(client.getConnectionState()).toEqual({ status: "disposed" });
});
