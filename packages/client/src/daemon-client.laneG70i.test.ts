import { afterEach, expect, test } from "vitest";
import { z } from "zod";
import {
  DaemonClient,
  type DaemonTransport,
  type DaemonTransportFactory,
} from "./daemon-client.js";

type Wire = string | Uint8Array | ArrayBuffer;
interface Attempt {
  sent: Wire[];
  closeCalls: Array<{ code?: number; reason?: string }>;
  emitOpen(): void;
  emitClose(event?: unknown): void;
  emitMessage(data: unknown): void;
}

function memoryFactory(): { factory: DaemonTransportFactory; attempts: Attempt[] } {
  const attempts: Attempt[] = [];
  const factory: DaemonTransportFactory = () => {
    const sent: Wire[] = [];
    const closeCalls: Array<{ code?: number; reason?: string }> = [];
    const opens = new Set<() => void>();
    const closes = new Set<(event?: unknown) => void>();
    const messages = new Set<(data: unknown, binary: boolean) => void>();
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
      onError: () => () => {},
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

function session(payload: Record<string, unknown>): string {
  return JSON.stringify({ type: "session", message: payload });
}
function message(attempt: Attempt): Record<string, unknown> {
  const data = attempt.sent.at(-1);
  if (typeof data !== "string") throw new Error("Expected text frame");
  const frame = z.record(z.string(), z.unknown()).parse(JSON.parse(data));
  if (!frame.message || typeof frame.message !== "object")
    throw new Error("Expected session message");
  return z.record(z.string(), z.unknown()).parse(frame.message);
}
function reply(attempt: Attempt, type: string, id: string, payload: Record<string, unknown>): void {
  attempt.emitMessage(session({ type, payload: { ...payload, requestId: id } }));
}
const clients: DaemonClient[] = [];
afterEach(async () => {
  for (const client of clients.splice(0).toReversed()) await client.close();
});

function serverInfo(serverId: string): string {
  return session({
    type: "status",
    payload: {
      status: "server_info",
      serverId,
      hostname: null,
      version: "0.14.8",
      features: { ownedSubscriptions: true },
    },
  });
}

test("requests issued during handshake queue and flush after the server info transition", async () => {
  const memory = memoryFactory();
  const client = new DaemonClient({
    url: "ws://lane-g70i.test",
    clientId: "lane-g70i-queue",
    reconnect: { enabled: false },
    transportFactory: memory.factory,
  });
  clients.push(client);
  const connecting = client.connect();
  const attempt = memory.attempts[0];
  if (!attempt) throw new Error("Missing transport attempt");

  const pending = client.fetchWorkspaces({ requestId: "queued-workspace", page: { limit: 10 } });
  expect(attempt.sent).toEqual([]);
  attempt.emitOpen();
  expect(attempt.sent).toHaveLength(1);
  attempt.emitMessage(serverInfo("server-lane-g70i"));
  await connecting;

  const request = message(attempt);
  expect(request).toEqual({
    type: "fetch_workspaces_request",
    requestId: "queued-workspace",
    page: { limit: 10 },
  });
  reply(attempt, "fetch_workspaces_response", "queued-workspace", {
    entries: [],
    emptyProjects: [],
    pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
  });
  await expect(pending).resolves.toEqual({
    requestId: "queued-workspace",
    entries: [],
    emptyProjects: [],
    pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
  });
});

test("a reconnecting client rejects old waiters, creates a fresh transport, and closes the old route", async () => {
  const memory = memoryFactory();
  const client = new DaemonClient({
    url: "ws://lane-g70i.test",
    clientId: "lane-g70i-reconnect",
    reconnect: { enabled: true, baseDelayMs: 1, maxDelayMs: 1 },
    transportFactory: memory.factory,
  });
  clients.push(client);
  const firstConnect = client.connect();
  const first = memory.attempts[0];
  if (!first) throw new Error("Missing first transport");
  first.emitOpen();
  first.emitMessage(serverInfo("server-lane-g70i"));
  await firstConnect;

  const pending = client.listTerminals("/repo", "old-request");
  expect(message(first)).toEqual({
    type: "list_terminals_request",
    cwd: "/repo",
    requestId: "old-request",
  });
  first.emitClose({ code: 1006, reason: "route lost" });
  await expect(pending).rejects.toMatchObject({
    code: "DAEMON_CONNECTION_LOST",
    message: "route lost",
  });
  expect(client.getConnectionState()).toMatchObject({
    status: "disconnected",
    reason: "route lost",
  });

  await new Promise<void>((resolve) => setTimeout(resolve, 2));
  const second = memory.attempts[1];
  if (!second) throw new Error("Missing replacement transport");
  second.emitOpen();
  second.emitMessage(serverInfo("server-lane-g70i"));
  expect(client.getConnectionState()).toEqual({ status: "connected" });
  expect(first.closeCalls).toEqual([{ code: 1001, reason: "Reconnecting" }]);
  await client.close();
  expect(second.closeCalls).toEqual([{ code: 1000, reason: "Client closed" }]);
});
