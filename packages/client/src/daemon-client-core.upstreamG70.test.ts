import { afterEach, expect, test } from "vitest";
import { z } from "zod";
import {
  encodeTerminalStreamFrame,
  TerminalStreamOpcode,
} from "@getpaseo/protocol/binary-frames/index";
import {
  DaemonClientCore,
  type DaemonTransport,
  type DaemonTransportFactory,
} from "./daemon-client.js";
import type { TerminalStreamEvent } from "./terminal-stream-router.js";

type Wire = string | Uint8Array | ArrayBuffer;
interface Attempt {
  sent: Wire[];
  emitOpen(): void;
  emitMessage(data: unknown): void;
  emitClose(event?: unknown): void;
}
function transportFixture(): { factory: DaemonTransportFactory; attempts: Attempt[] } {
  const attempts: Attempt[] = [];
  const factory: DaemonTransportFactory = () => {
    const sent: Wire[] = [];
    const opens = new Set<() => void>();
    const messages = new Set<(data: unknown, binary: boolean) => void>();
    const closes = new Set<(event?: unknown) => void>();
    const transport: DaemonTransport = {
      send: (data) => {
        sent.push(data);
      },
      close: () => {},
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
      emitOpen: () => {
        for (const handler of opens) handler();
      },
      emitMessage: (data) => {
        const binary = typeof data !== "string";
        for (const handler of messages) handler(data, binary);
      },
      emitClose: (event) => {
        for (const handler of closes) handler(event);
      },
    };
    attempts.push(attempt);
    return transport;
  };
  return { factory, attempts };
}
function session(message: Record<string, unknown>): string {
  return JSON.stringify({ type: "session", message });
}
function lastMessage(attempt: Attempt): Record<string, unknown> {
  const raw = attempt.sent.at(-1);
  if (typeof raw !== "string") throw new Error("Expected text frame");
  const frame = z.record(z.string(), z.unknown()).parse(JSON.parse(raw));
  if (!frame.message || typeof frame.message !== "object")
    throw new Error("Expected session message");
  return z.record(z.string(), z.unknown()).parse(frame.message);
}
const clients: DaemonClientCore[] = [];
afterEach(async () => {
  for (const client of clients.splice(0).toReversed()) await client.close();
});
async function connected(
  features: Record<string, boolean>,
): Promise<{ client: DaemonClientCore; attempt: Attempt }> {
  const memory = transportFixture();
  const client = new DaemonClientCore({
    url: "ws://upstream-g70.test",
    clientId: "upstream-g70",
    reconnect: { enabled: false },
    transportFactory: memory.factory,
  });
  clients.push(client);
  const connecting = client.connect();
  const attempt = memory.attempts[0];
  if (!attempt) throw new Error("Missing attempt");
  attempt.emitOpen();
  attempt.emitMessage(
    session({
      type: "status",
      payload: {
        status: "server_info",
        serverId: "upstream-g70",
        hostname: null,
        version: "0.22.4",
        features,
      },
    }),
  );
  await connecting;
  return { client, attempt };
}

test("new tunnel and MCP APIs gate capabilities, correlate requests, and restore observed status", async () => {
  const unsupported = await connected({});
  await expect(unsupported.client.createNetworkTunnelTicket("unsupported")).rejects.toMatchObject({
    code: "unsupported_capability",
  });
  expect(unsupported.attempt.sent).toHaveLength(1);

  const { client, attempt } = await connected({
    networkTunnel: true,
    tunnelProviders: true,
    mcpServer: true,
  });
  const ticket = client.createNetworkTunnelTicket("ticket-1");
  expect(lastMessage(attempt)).toEqual({
    type: "network.tunnel.create_ticket.request",
    requestId: "ticket-1",
  });
  attempt.emitMessage(
    session({
      type: "network.tunnel.create_ticket.response",
      payload: { requestId: "ticket-1", ticket: "ticket-value", expiresAtMs: 123456 },
    }),
  );
  await expect(ticket).resolves.toEqual({
    requestId: "ticket-1",
    ticket: "ticket-value",
    expiresAtMs: 123456,
  });

  const providers = client.listTunnelProviders("providers-1");
  expect(lastMessage(attempt)).toEqual({
    type: "tunnel.providers.list.request",
    requestId: "providers-1",
  });
  attempt.emitMessage(
    session({
      type: "tunnel.providers.list.response",
      payload: {
        requestId: "providers-1",
        providers: [
          {
            id: "cloudflared",
            pluginId: "plugin.tunnel",
            label: "Cloudflare",
            availability: { status: "available" },
          },
        ],
      },
    }),
  );
  await expect(providers).resolves.toMatchObject({
    requestId: "providers-1",
    providers: [{ id: "cloudflared", availability: { status: "available" } }],
  });

  const status = client.getMcpServerStatus();
  const statusRequest = lastMessage(attempt);
  expect(statusRequest).toMatchObject({ type: "mcp_server.get_status.request" });
  attempt.emitMessage(
    session({
      type: "mcp_server.get_status.response",
      payload: {
        requestId: statusRequest.requestId,
        status: {
          enabled: false,
          tunnel: null,
          publicUrl: null,
          mcpUrls: [],
          auth: { bearerTokens: false, defaultPermissions: [] },
        },
      },
    }),
  );
  await expect(status).resolves.toMatchObject({ enabled: false, mcpUrls: [] });

  const observed = client.observeMcpServerStatus();
  const observeRequest = lastMessage(attempt);
  expect(observeRequest).toMatchObject({ type: "mcp_server.get_status.request", observe: true });
  attempt.emitMessage(
    session({
      type: "mcp_server.get_status.response",
      payload: {
        requestId: observeRequest.requestId,
        subscriptionId: "mcp-status-sub",
        status: {
          enabled: false,
          tunnel: null,
          publicUrl: null,
          mcpUrls: [],
          auth: { bearerTokens: false, defaultPermissions: [] },
        },
      },
    }),
  );
  await expect(observed.ready).resolves.toMatchObject({
    subscriptionId: "mcp-status-sub",
    status: { enabled: false },
  });
  await observed.release();
});

test("terminal replay is delivered and its public subscription releases through the core", async () => {
  const { client, attempt } = await connected({ terminalChunkedReplay: true });
  const replay: string[] = [];
  const subscription = client.observeTerminal(
    "terminal-1",
    (event: TerminalStreamEvent) => {
      if (event.type === "replay") replay.push(event.replay.type);
    },
    { requestId: "terminal-core-1" },
  );
  const request = lastMessage(attempt);
  expect(request).toMatchObject({
    type: "subscribe_terminal_request",
    terminalId: "terminal-1",
    requestId: "terminal-core-1",
  });
  attempt.emitMessage(
    session({
      type: "subscribe_terminal_response",
      payload: {
        terminalId: "terminal-1",
        slot: 7,
        subscriptionId: "terminal-core-sub",
        error: null,
        requestId: "terminal-core-1",
      },
    }),
  );
  await subscription.ready;
  attempt.emitMessage(
    encodeTerminalStreamFrame({
      opcode: TerminalStreamOpcode.Restore,
      slot: 7,
      payload: new TextEncoder().encode("replay"),
    }),
  );
  expect(replay).toEqual(["begin", "data", "end"]);
  const releasing = subscription.release();
  for (let step = 0; step < 6; step += 1) await Promise.resolve();
  const release = lastMessage(attempt);
  expect(release).toMatchObject({
    type: "unsubscribe_terminal_request",
    terminalId: "terminal-1",
    requestId: expect.any(String),
  });
  await releasing;
});

test("connected-host route RPCs open, forward a frame, and close the public scope", async () => {
  const { client, attempt } = await connected({ connectedHosts: true });
  const opening = client.openHostRoute("host-1", "scope-1");
  const openRequest = lastMessage(attempt);
  expect(openRequest).toEqual({
    type: "hosts.route.open.request",
    serverId: "host-1",
    scopeId: "scope-1",
    requestId: openRequest.requestId,
  });
  attempt.emitMessage(
    session({
      type: "hosts.route.open.response",
      payload: { requestId: openRequest.requestId, routeId: "route-1" },
    }),
  );
  await expect(opening).resolves.toBe("route-1");
  client.sendHostFrame("route-1", "hello host");
  expect(lastMessage(attempt)).toEqual({
    type: "hosts.route.frame.request",
    routeId: "route-1",
    data: "hello host",
    binary: false,
  });
  client.closeHostRoute("route-1");
  expect(lastMessage(attempt)).toEqual({ type: "hosts.route.close.request", routeId: "route-1" });
});

test("a submitted RPC becomes an unknown outcome on disconnect and ignores its late response", async () => {
  const { client, attempt } = await connected({});
  const pending = client.listTerminals("/repo", "disconnect-request");
  expect(lastMessage(attempt)).toEqual({
    type: "list_terminals_request",
    cwd: "/repo",
    requestId: "disconnect-request",
  });
  attempt.emitClose({ code: 1006, reason: "transport dropped" });
  await expect(pending).rejects.toMatchObject({
    name: "DaemonConnectionError",
    code: "DAEMON_CONNECTION_LOST",
    outcome: "unknown",
    message: "transport dropped",
  });
  attempt.emitMessage(
    session({
      type: "list_terminals_response",
      payload: { requestId: "disconnect-request", cwd: "/repo", terminals: [] },
    }),
  );
  expect(client.getConnectionState()).toMatchObject({
    status: "disconnected",
    reason: "transport dropped",
  });
});

test("MCP status ownership releases exactly once after an observed response", async () => {
  const { client, attempt } = await connected({ mcpServer: true });
  const observed = client.observeMcpServerStatus();
  const request = lastMessage(attempt);
  attempt.emitMessage(
    session({
      type: "mcp_server.get_status.response",
      payload: {
        requestId: request.requestId,
        subscriptionId: "mcp-core-release",
        status: {
          enabled: true,
          tunnel: null,
          publicUrl: null,
          mcpUrls: ["http://mcp.test"],
          auth: { bearerTokens: true, defaultPermissions: [] },
        },
      },
    }),
  );
  await expect(observed.ready).resolves.toMatchObject({
    subscriptionId: "mcp-core-release",
    status: { enabled: true },
  });
  await observed.release();
  expect(client.getConnectionState()).toEqual({ status: "connected" });
});
