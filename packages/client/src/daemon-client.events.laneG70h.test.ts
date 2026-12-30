import { afterEach, expect, test } from "vitest";
import { z } from "zod";
import {
  DaemonClient,
  type DaemonTransport,
  type DaemonTransportFactory,
} from "./daemon-client.js";

type WireData = string | Uint8Array | ArrayBuffer;
interface Attempt {
  sent: WireData[];
  emitOpen(): void;
  emitMessage(data: unknown): void;
}

function fixture(): { factory: DaemonTransportFactory; attempts: Attempt[] } {
  const attempts: Attempt[] = [];
  const factory: DaemonTransportFactory = () => {
    const sent: WireData[] = [];
    const opens = new Set<() => void>();
    const messages = new Set<(data: unknown, binary: boolean) => void>();
    const transport: DaemonTransport = {
      send: (data) => {
        sent.push(data);
      },
      close: () => {},
      onOpen: (handler) => {
        opens.add(handler);
        return () => opens.delete(handler);
      },
      onClose: () => () => {},
      onError: () => () => {},
      onMessage: (handler) => {
        messages.add(handler);
        return () => messages.delete(handler);
      },
    };
    const attempt: Attempt = {
      sent,
      emitOpen: () => {
        for (const handler of opens) handler();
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
  if (typeof frame.message !== "object" || frame.message === null)
    throw new Error("Expected session message");
  return z.record(z.string(), z.unknown()).parse(frame.message);
}

const clients: DaemonClient[] = [];
afterEach(async () => {
  for (const client of clients.splice(0).toReversed()) await client.close();
});

async function connect(): Promise<{ client: DaemonClient; attempt: Attempt }> {
  const memory = fixture();
  const client = new DaemonClient({
    url: "ws://lane-g70h-events.test",
    clientId: "lane-g70h-events",
    reconnect: { enabled: false },
    transportFactory: memory.factory,
  });
  clients.push(client);
  const connected = client.connect();
  const attempt = memory.attempts[0];
  if (!attempt) throw new Error("Missing transport attempt");
  attempt.emitOpen();
  attempt.emitMessage(
    session({
      type: "status",
      payload: {
        status: "server_info",
        serverId: "server-lane-g70h-events",
        hostname: null,
        version: "0.14.8",
        features: { ownedSubscriptions: true },
      },
    }),
  );
  await connected;
  return { client, attempt };
}

test("typed, raw, and attention listeners receive independent daemon event channels", async () => {
  const { client, attempt } = await connect();
  const typed: string[] = [];
  const raw: string[] = [];
  const attention: string[] = [];
  const unsubscribeTyped = client.on("agent_deleted", (event) => typed.push(event.payload.agentId));
  const unsubscribeRaw = client.subscribeRawMessages((event) => raw.push(event.type));
  const unsubscribeAttention = client.onAgentAttentionRequired((event) =>
    attention.push(`${event.agentId}:${event.reason}`),
  );

  attempt.emitMessage(
    session({
      type: "agent_deleted",
      payload: { agentId: "agent-1", requestId: "delete-1" },
    }),
  );
  attempt.emitMessage(
    session({
      type: "agent_attention_required",
      payload: {
        agentId: "agent-1",
        reason: "permission",
        timestamp: "2026-12-28T00:00:00.000Z",
        shouldNotify: true,
      },
    }),
  );
  attempt.emitMessage(
    session({
      type: "providers_snapshot_update",
      payload: { entries: [], generatedAt: "2026-12-28T00:00:00.000Z" },
    }),
  );

  expect(typed).toEqual(["agent-1"]);
  expect(raw).toEqual(["agent_deleted", "agent_attention_required", "providers_snapshot_update"]);
  expect(attention).toEqual(["agent-1:permission"]);

  unsubscribeTyped();
  unsubscribeRaw();
  unsubscribeAttention();
  attempt.emitMessage(
    session({ type: "agent_deleted", payload: { agentId: "agent-2", requestId: "delete-2" } }),
  );
  expect(typed).toEqual(["agent-1"]);
  expect(raw).toEqual(["agent_deleted", "agent_attention_required", "providers_snapshot_update"]);
});

test("invalid correlated responses reject only their waiter with protocol metadata", async () => {
  const { client, attempt } = await connect();
  const pending = client.listTerminals("/repo", "term-invalid");
  expect(message(attempt)).toEqual({
    type: "list_terminals_request",
    cwd: "/repo",
    requestId: "term-invalid",
  });
  attempt.emitMessage(
    session({
      type: "list_terminals_response",
      payload: { requestId: "term-invalid", terminals: [{ id: "missing-cwd" }] },
    }),
  );
  await expect(pending).rejects.toMatchObject({
    name: "DaemonProtocolError",
    code: "invalid_response",
    requestId: "term-invalid",
    responseType: "list_terminals_response",
  });
});
