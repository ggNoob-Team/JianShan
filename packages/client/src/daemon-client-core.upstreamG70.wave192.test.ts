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

type Wire = string | Uint8Array | ArrayBuffer;
interface Attempt {
  sent: Wire[];
  emitOpen(): void;
  emitMessage(data: unknown): void;
  emitClose(event?: unknown): void;
}
function fixture(): { factory: DaemonTransportFactory; attempts: Attempt[] } {
  const attempts: Attempt[] = [];
  const factory: DaemonTransportFactory = () => {
    const sent: Wire[] = [];
    const opens = new Set<() => void>();
    const closes = new Set<(event?: unknown) => void>();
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
function session(message: Record<string, unknown>): string {
  return JSON.stringify({ type: "session", message });
}
function last(attempt: Attempt): Record<string, unknown> {
  const raw = attempt.sent.at(-1);
  if (typeof raw !== "string") throw new Error("Expected text frame");
  const frame = z.record(z.string(), z.unknown()).parse(JSON.parse(raw));
  if (!frame.message || typeof frame.message !== "object")
    throw new Error("Expected session message");
  return z.record(z.string(), z.unknown()).parse(frame.message);
}
function reply(
  attempt: Attempt,
  type: string,
  requestId: string,
  payload: Record<string, unknown>,
): void {
  attempt.emitMessage(session({ type, payload: { ...payload, requestId } }));
}
const clients: DaemonClientCore[] = [];
afterEach(async () => {
  for (const client of clients.splice(0).toReversed()) await client.close();
});
async function connected(
  features: Record<string, boolean> = {},
): Promise<{ client: DaemonClientCore; attempt: Attempt }> {
  const memory = fixture();
  const client = new DaemonClientCore({
    url: "ws://wave192.test",
    clientId: "wave192",
    reconnect: { enabled: false },
    transportFactory: memory.factory,
    livenessHeartbeat: false,
  });
  const connecting = client.connect();
  const attempt = memory.attempts[0];
  if (!attempt) throw new Error("Missing attempt");
  attempt.emitOpen();
  attempt.emitMessage(
    session({
      type: "status",
      payload: {
        status: "server_info",
        serverId: "wave192",
        hostname: null,
        version: "0.22.4",
        features,
      },
    }),
  );
  await connecting;
  return { client, attempt };
}

test("fetches a workspace page and preserves correlation", async () => {
  const { client, attempt } = await connected();
  const pending = client.fetchWorkspaces({ requestId: "w1", page: { limit: 5 } });
  expect(last(attempt)).toEqual({
    type: "fetch_agents_request",
    requestId: "w1",
    scope: "active",
    sort: [{ key: "updated_at", direction: "desc" }],
    page: { limit: 5 },
  });
  reply(attempt, "fetch_workspaces_response", "w1", {
    entries: [],
    emptyProjects: [],
    pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
  });
  await expect(pending).resolves.toMatchObject({ requestId: "w1", entries: [] });
});

test("reads a text file through the explorer RPC", async () => {
  const { client, attempt } = await connected();
  const pending = client.readFile("/repo", "README.md", "file1");
  expect(last(attempt)).toMatchObject({
    type: "file_explorer_request",
    cwd: "/repo",
    path: "README.md",
    mode: "file",
    requestId: "file1",
  });
  reply(attempt, "file_explorer_response", "file1", {
    cwd: "/repo",
    path: "README.md",
    mode: "file",
    directory: null,
    file: {
      path: "README.md",
      kind: "text",
      encoding: "utf-8",
      content: "ok",
      mimeType: "text/plain",
      size: 2,
      modifiedAt: "2026-12-30T00:00:00.000Z",
    },
    error: null,
  });
  await expect(pending).resolves.toMatchObject({
    bytes: new Uint8Array([111, 107]),
    size: 2,
    kind: "text",
  });
});

test("terminal output and replay events route to the subscribed slot", async () => {
  const { client, attempt } = await connected();
  const events: string[] = [];
  const sub = client.observeTerminal("term", (event) => {
    if (event.type === "replay") events.push(event.replay.type);
  });
  const request = last(attempt);
  reply(attempt, "subscribe_terminal_response", z.string().parse(request.requestId), {
    terminalId: "term",
    slot: 4,
    subscriptionId: "sub4",
    error: null,
  });
  await sub.ready;
  attempt.emitMessage(
    encodeTerminalStreamFrame({
      opcode: TerminalStreamOpcode.Restore,
      slot: 4,
      payload: new TextEncoder().encode("x"),
    }),
  );
  expect(events).toEqual(["begin", "data", "end"]);
  await sub.release();
});

test("starts and completes a workspace local job", async () => {
  const { client, attempt } = await connected({ localJobs: true });
  const pending = client.startLocalJob({
    workspaceId: "workspace-1",
    command: "echo",
    args: ["ok"],
    requestId: "job1",
  });
  expect(last(attempt)).toMatchObject({
    type: "local.job.start.request",
    workspaceId: "workspace-1",
    command: "echo",
    args: ["ok"],
    requestId: "job1",
  });
  reply(attempt, "local.job.start.response", "job1", {
    job: {
      id: "job-1",
      status: "completed",
      command: "echo",
      args: ["ok"],
      exitCode: 0,
      stdout: "ok",
      stderr: "",
      startedAt: "2026-12-30T00:00:00.000Z",
      finishedAt: "2026-12-30T00:00:01.000Z",
    },
    error: null,
  });
  await expect(pending).resolves.toMatchObject({ id: "job-1", status: "completed" });
});

test("opens, forwards, and closes a connected-host route", async () => {
  const { client, attempt } = await connected({ connectedHosts: true });
  const opened = client.openHostRoute("host-1", "scope-1");
  const req = last(attempt);
  expect(req).toMatchObject({
    type: "hosts.route.open.request",
    serverId: "host-1",
    scopeId: "scope-1",
  });
  reply(attempt, "hosts.route.open.response", z.string().parse(req.requestId), {
    routeId: "route-1",
  });
  await expect(opened).resolves.toBe("route-1");
  client.sendHostFrame("route-1", "hello");
  expect(last(attempt)).toMatchObject({
    type: "hosts.route.frame.request",
    routeId: "route-1",
    data: "hello",
    binary: false,
  });
  client.closeHostRoute("route-1");
  expect(last(attempt)).toMatchObject({ type: "hosts.route.close.request", routeId: "route-1" });
});

test("configures MCP status through a successful public RPC", async () => {
  const { client, attempt } = await connected({ mcpServer: true });
  const pending = client.configureMcpServer({ enabled: true, publicUrl: "https://mcp.test" });
  const req = last(attempt);
  expect(req).toMatchObject({
    type: "mcp_server.configure.request",
    enabled: true,
    publicUrl: "https://mcp.test",
  });
  reply(attempt, "mcp_server.configure.response", z.string().parse(req.requestId), {
    status: {
      enabled: true,
      tunnel: null,
      publicUrl: "https://mcp.test",
      mcpUrls: ["https://mcp.test"],
      auth: { bearerTokens: true, defaultPermissions: [] },
    },
  });
  await expect(pending).resolves.toMatchObject({ enabled: true, publicUrl: "https://mcp.test" });
});

test("rejects an in-flight request as an unknown disconnect outcome and ignores late frames", async () => {
  const { client, attempt } = await connected();
  const pending = client.listTerminals("/repo", "late1");
  expect(last(attempt)).toMatchObject({ type: "list_terminals_request", requestId: "late1" });
  attempt.emitClose({ code: 1006, reason: "offline" });
  await expect(pending).rejects.toMatchObject({
    code: "DAEMON_CONNECTION_LOST",
    outcome: "unknown",
    message: "offline",
  });
  attempt.emitMessage(
    session({
      type: "list_terminals_response",
      payload: { requestId: "late1", cwd: "/repo", terminals: [] },
    }),
  );
  expect(client.getConnectionState()).toMatchObject({ status: "disconnected" });
});

test("releases an owned MCP subscription without losing connection", async () => {
  const { client, attempt } = await connected({ mcpServer: true });
  const observed = client.observeMcpServerStatus();
  const req = last(attempt);
  reply(attempt, "mcp_server.get_status.response", z.string().parse(req.requestId), {
    subscriptionId: "mcp-sub",
    status: {
      enabled: false,
      tunnel: null,
      publicUrl: null,
      mcpUrls: [],
      auth: { bearerTokens: false, defaultPermissions: [] },
    },
  });
  await observed.ready;
  await observed.release();
  expect(client.getConnectionState()).toEqual({ status: "connected" });
});
