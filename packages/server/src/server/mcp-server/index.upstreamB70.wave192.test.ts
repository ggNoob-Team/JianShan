import { EventEmitter } from "node:events";
import { IncomingMessage, ServerResponse, type IncomingHttpHeaders } from "node:http";
import { Socket } from "node:net";
import express from "express";
import { McpServer } from "@modelcontextprotocol/server";
import type {
  DaemonPermission,
  McpServerAccess,
  McpServerStatus,
  TunnelExposure,
} from "@getpaseo/protocol/messages";
import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { openDaemonDatabase } from "../database/index.js";
import type { DaemonMcpServerConfig } from "../persisted-config.js";
import type { ExposeTunnelInput, TunnelManagerEvent } from "../tunnels/manager.js";
import {
  mcpServerSchema,
  PaseoMcpServer,
  type McpServerDaemonAddress,
  type McpServerOptions,
} from "./index.js";

// Replace only the listener boundary. The actual daemon and tunnel routers still handle requests.
const { bind } = vi.hoisted(() => ({ bind: vi.fn<(app: express.Express) => MemoryListener>() }));
vi.mock("node:http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:http")>()),
  createServer: bind,
}));
vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:os")>()),
  networkInterfaces: () => ({
    lan: [
      { family: "IPv4", address: "192.0.2.12", internal: false },
      { family: "IPv6", address: "2001:db8::1", internal: false },
    ],
    duplicate: [{ family: "IPv4", address: "192.0.2.12", internal: false }],
    loop: [{ family: "IPv4", address: "127.0.0.2", internal: true }],
  }),
}));

class MemoryListener extends EventEmitter {
  constructor(
    readonly app: express.Express,
    readonly port: number | null,
  ) {
    super();
  }
  readonly listen = vi.fn((_port: number, _host: string, ready: () => void) => {
    ready();
  });
  address() {
    return this.port === null ? null : { port: this.port };
  }
  readonly closeAllConnections = vi.fn<() => void>();
  readonly close = vi.fn((done: () => void) => {
    done();
  });
}

const instant = "2026-12-30T10:00:00.000Z";
const local = "http://127.0.0.1:7200";
const owner = new Set<DaemonPermission>([
  "daemon.read",
  "workspace.read",
  "access.manage",
  "tunnel.manage",
]);
const accessOnly = new Set<DaemonPermission>(["access.manage"]);
const networkOnly = new Set<DaemonPermission>(["tunnel.manage"]);
const metadata = "/.well-known/oauth-protected-resource";

// IncomingMessage needs a Socket for its stream API. It is never connected or bound.
async function request(
  app: express.Express,
  path = "/mcp",
  options: { method?: string; headers?: IncomingHttpHeaders; body?: unknown } = {},
) {
  const socket = new Socket();
  const req = new IncomingMessage(socket);
  req.url = path;
  req.method = options.method ?? "POST";
  req.headers = {
    host: "127.0.0.1:7200",
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
    ...options.headers,
  };
  Object.assign(req, {
    body: options.body ?? { jsonrpc: "2.0", id: 17, method: "tools/list", params: {} },
  });
  const res = new ServerResponse(req);
  const chunks: Buffer[] = [];
  try {
    await new Promise<void>((resolve) => {
      Object.assign(res, {
        write(chunk: Uint8Array) {
          chunks.push(Buffer.from(chunk));
          return true;
        },
        end(chunk?: string) {
          if (chunk) chunks.push(Buffer.from(chunk));
          resolve();
          return res;
        },
      });
      app(req, res);
    });
    const text = Buffer.concat(chunks).toString("utf8");
    return {
      status: res.statusCode,
      challenge: res.getHeader("WWW-Authenticate"),
      location: res.getHeader("Location"),
      text,
      json(): unknown {
        return JSON.parse(text);
      },
    };
  } finally {
    socket.destroy();
  }
}

function makeTunnels() {
  const subscriptions = new Set<(event: TunnelManagerEvent) => void>();
  let current: TunnelExposure | null = null;
  const close = vi.fn(async (id: string) => {
    if (current?.id !== id) return false;
    current = null;
    return true;
  });
  const expose = vi.fn(async (input: ExposeTunnelInput): Promise<TunnelExposure> => {
    const opening: TunnelExposure = {
      id: input.id ?? "missing",
      providerId: input.providerId,
      target: { host: input.host, port: input.port },
      state: "connecting",
      url: null,
      stability: null,
      detail: null,
      error: null,
      createdAt: instant,
      updatedAt: instant,
    };
    // The manager can already be ready by the time the caller awaits the opening snapshot.
    current = {
      ...opening,
      state: "ready",
      stability: "stable",
      url: `https://${input.providerId}.example`,
    };
    return opening;
  });
  const getExposure = vi.fn((id: string) => (current?.id === id ? current : null));
  const api: McpServerOptions["tunnels"] = {
    subscribe(listener) {
      subscriptions.add(listener);
      return () => {
        subscriptions.delete(listener);
      };
    },
    expose,
    close,
    getExposure,
  };
  function publish(event: TunnelManagerEvent) {
    for (const listener of subscriptions) listener(event);
  }
  return {
    api,
    expose,
    close,
    getExposure,
    subscriptions,
    publish,
    end() {
      if (!current) throw new Error("No active tunnel");
      const previous = current;
      current = null;
      publish({
        type: "exposure.changed",
        exposure: { ...previous, state: "error", error: "provider disconnected" },
      });
    },
  };
}

function fixture(
  initial: DaemonMcpServerConfig,
  address: McpServerDaemonAddress | null = { host: "127.0.0.1", port: 7200 },
) {
  let saved = structuredClone(initial);
  let clock = Date.parse(instant);
  const logger = createTestLogger();
  const database = openDaemonDatabase({ path: ":memory:", modules: [mcpServerSchema], logger });
  const tunnels = makeTunnels();
  const listeners: MemoryListener[] = [];
  bind.mockImplementation((app) => {
    const listener = new MemoryListener(app, 42000 + listeners.length);
    listeners.push(listener);
    return listener;
  });
  const update = vi.fn<McpServerOptions["config"]["update"]>(async (change) => {
    saved = change(saved);
  });
  const create = vi.fn((permissions: readonly DaemonPermission[]) => {
    const sdk = new McpServer(
      { name: "offline-tools", version: "1.0.0" },
      { capabilities: { tools: {} } },
    );
    sdk.registerTool(
      "inspect_scope",
      { description: permissions.join(","), inputSchema: z.object({}) },
      async () => ({ content: [] }),
    );
    return sdk;
  });
  const server = new PaseoMcpServer({
    database,
    logger,
    tunnels: tunnels.api,
    config: { read: () => saved, update },
    getDaemonAddress: () => address,
    createMcpServer: create,
    now: () => new Date(clock),
  });
  const app = express();
  app.use(server.routes);
  const statuses: McpServerStatus[] = [];
  const unsubscribe = server.subscribeStatus((status) => {
    statuses.push(status);
  });
  let stopping: Promise<void> | undefined;
  function stop() {
    stopping ??= server.stop();
    return stopping;
  }
  cleanup = async () => {
    try {
      await stop();
    } finally {
      database.close();
    }
  };
  return {
    server,
    app,
    tunnels,
    statuses,
    create,
    update,
    database,
    stop,
    unsubscribe,
    config: () => structuredClone(saved),
    advance(ms: number) {
      clock += ms;
    },
    listener(index: number) {
      const item = listeners[index];
      if (!item) throw new Error(`Missing listener ${index}`);
      return item;
    },
    reload(config: DaemonMcpServerConfig) {
      saved = config;
      return new Promise<McpServerStatus>((resolve) => {
        const release = server.subscribeStatus((status) => {
          release();
          resolve(status);
        });
        tunnels.publish({ type: "providers.changed" });
      });
    },
  };
}

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  try {
    await cleanup?.();
  } finally {
    cleanup = undefined;
    bind.mockReset();
    vi.restoreAllMocks();
  }
});

function bearer(token: string) {
  return { headers: { authorization: `Bearer ${token}` } };
}

test("starts with the saved open scope, reloads deduplicated scopes and stops both daemon paths immediately", async () => {
  const h = fixture(
    {
      enabled: true,
      publicUrl: "https://Portal.example:443/",
      auth: { bearerTokens: false, defaultPermissions: ["daemon.read"] },
    },
    { host: "::", port: 7200 },
  );
  expect((await request(h.app)).status).toBe(404);
  await h.server.start();
  expect(h.statuses).toEqual([
    {
      enabled: true,
      publicUrl: "https://portal.example",
      mcpUrls: ["https://portal.example/mcp", "http://192.0.2.12:7200/mcp", `${local}/mcp`],
      auth: { bearerTokens: false, oauth: false, defaultPermissions: ["daemon.read"] },
      tunnel: null,
    },
  ]);
  const first = await request(h.app, "/mcp/agents", bearer("ignored-local-input"));
  expect(first.status).toBe(200);
  expect(first.text).toContain('"description":"daemon.read"');
  await h.server.configure(
    { auth: { defaultPermissions: ["workspace.read", "workspace.read", "daemon.read"] } },
    owner,
  );
  expect(h.config().auth).toEqual({
    bearerTokens: false,
    defaultPermissions: ["workspace.read", "daemon.read"],
  });
  const second = await request(h.app);
  expect(second.status).toBe(200);
  expect(second.text).toContain('"description":"workspace.read,daemon.read"');
  h.unsubscribe();
  await h.server.configure({ enabled: false }, networkOnly);
  expect((await request(h.app)).status).toBe(404);
  await h.server.configure({ enabled: true }, owner);
  const stopped = h.stop();
  expect((await request(h.app, "/mcp/agents")).status).toBe(404);
  await stopped;
  expect(h.statuses).toHaveLength(2);
  expect(h.tunnels.subscriptions.size).toBe(0);
  expect(h.create.mock.calls).toEqual([[["daemon.read"]], [["workspace.read", "daemon.read"]]]);
  expect(bind).not.toHaveBeenCalled();
});

test("revocation affects the next request without leaking secret material or falling back to saved defaults", async () => {
  const h = fixture({ enabled: true, auth: { defaultPermissions: ["workspace.read"] } });
  await h.server.start();
  const events: McpServerAccess[] = [];
  const release = h.server.subscribeAccess((event) => {
    events.push(event);
  });
  const issued = await h.server.createToken({
    label: "memory-only",
    grantor: owner,
    permissions: ["daemon.read", "daemon.read"],
    expiresAt: "2026-12-30T12:02:00+02:00",
  });
  const expected = {
    id: issued.credential.id,
    label: "memory-only",
    authKind: "token",
    permissions: ["daemon.read"],
    createdAt: instant,
    lastUsedAt: null,
    expiresAt: "2026-12-30T10:02:00.000Z",
    redirectHost: null,
  };
  expect(events).toEqual([{ approvals: [], credentials: [expected] }]);
  const options = bearer(issued.token);
  h.advance(1000);
  expect((await request(h.app, "/mcp", options)).status).toBe(200);
  expect((await request(h.app, "/mcp/agents", options)).status).toBe(200);
  expect(events.slice(1)).toEqual([
    { approvals: [], credentials: [{ ...expected, lastUsedAt: "2026-12-30T10:00:01.000Z" }] },
  ]);
  expect(await h.server.revoke(issued.credential.id)).toBe(true);
  expect(await h.server.revoke(issued.credential.id)).toBe(false);
  expect(events.slice(2)).toEqual([{ credentials: [], approvals: [] }]);
  const denied = await request(h.app, "/mcp", options);
  expect(denied.status).toBe(401);
  expect(denied.challenge).toBe('Bearer error="invalid_token"');
  expect(denied.json()).toMatchObject({ error: "invalid_token" });
  expect(h.create.mock.calls).toEqual([[["daemon.read"]], [["daemon.read"]]]);
  release();
  await h.server.createToken({
    label: "replacement",
    grantor: owner,
    permissions: [],
    expiresAt: null,
  });
  expect(events).toHaveLength(3);
});

test("rejects bad grants atomically and switches between OAuth only, expiring bearer and open modes", async () => {
  const h = fixture({
    enabled: true,
    publicUrl: "https://proxy.example",
    auth: { oauth: true, bearerTokens: false, defaultPermissions: ["workspace.read"] },
  });
  await h.server.start();
  const spec = {
    label: "short-lived",
    grantor: owner,
    permissions: Array.of<DaemonPermission>("daemon.read"),
    expiresAt: "2026-12-30T10:01:00Z",
  };
  await expect(h.server.createToken({ ...spec, grantor: accessOnly })).rejects.toMatchObject({
    code: "permission_denied",
  });
  for (const expiresAt of [instant, "invalid date"]) {
    await expect(h.server.createToken({ ...spec, expiresAt })).rejects.toMatchObject({
      code: "invalid_config",
      message: "The expiry must be a future date.",
    });
  }
  await expect(h.server.createToken({ ...spec, label: "partial\0suffix" })).rejects.toMatchObject({
    code: "invalid_config",
    message: "The name cannot contain a NUL character.",
  });
  expect(h.server.getAccess()).toEqual({ credentials: [], approvals: [] });
  const { token } = await h.server.createToken(spec);
  const options = bearer(token);
  const oauthOnly = await request(h.app, "/mcp", {
    headers: {
      ...options.headers,
      "x-forwarded-host": ["proxy.example, unrelated.example", "ignored.example"],
    },
  });
  expect(oauthOnly.status).toBe(401);
  expect(oauthOnly.challenge).toBe(
    `Bearer error="invalid_token", resource_metadata="https://proxy.example${metadata}"`,
  );
  await h.server.configure({ auth: { bearerTokens: true } }, accessOnly);
  expect((await request(h.app, "/mcp", options)).status).toBe(200);
  h.advance(60_000);
  expect((await request(h.app, "/mcp", options)).status).toBe(401);
  await h.server.configure({ auth: { bearerTokens: false, oauth: false } }, owner);
  expect((await request(h.app, "/mcp", options)).status).toBe(200);
  expect(h.create.mock.calls).toEqual([[["daemon.read"]], [["workspace.read"]]]);
});

test("only widening an open endpoint requires its saved defaults; failed saves leave active access intact", async () => {
  const h = fixture(
    { enabled: false, auth: { bearerTokens: false, defaultPermissions: ["workspace.read"] } },
    { host: "[::1]", port: 7201 },
  );
  await h.server.start();
  await expect(h.server.configure({ enabled: true }, accessOnly)).rejects.toMatchObject({
    code: "permission_denied",
  });
  await expect(h.server.configure({ auth: { oauth: true } }, networkOnly)).rejects.toMatchObject({
    code: "permission_denied",
  });
  await expect(
    h.server.configure({ auth: { defaultPermissions: ["workspace.read"] } }, accessOnly),
  ).rejects.toMatchObject({ code: "permission_denied" });
  expect(h.update).not.toHaveBeenCalled();
  await expect(h.server.configure({ enabled: true }, networkOnly)).rejects.toMatchObject({
    code: "permission_denied",
    message: "You cannot grant permissions you do not hold: workspace.read.",
  });
  expect(h.config().enabled).toBe(false);
  const published = await h.server.configure(
    { enabled: true, publicUrl: " https://Proxy.example:443/ " },
    owner,
  );
  expect(published.mcpUrls).toEqual(["https://proxy.example/mcp", "http://[::1]:7201/mcp"]);
  expect(await h.server.configure({ publicUrl: "https://proxy.example" }, networkOnly)).toEqual(
    published,
  );
  await expect(
    h.server.configure({ publicUrl: "https://replacement.example" }, networkOnly),
  ).rejects.toMatchObject({ code: "permission_denied" });
  h.update.mockRejectedValueOnce(new Error("settings unavailable"));
  await expect(h.server.configure({ auth: { bearerTokens: true } }, accessOnly)).rejects.toThrow(
    "settings unavailable",
  );
  expect(h.server.getStatus()).toEqual(published);
  expect((await request(h.app)).status).toBe(200);
  expect(h.create.mock.calls).toEqual([[["workspace.read"]]]);
  const narrowed = await h.server.configure({ publicUrl: null }, networkOnly);
  expect(narrowed.mcpUrls).toEqual(["http://[::1]:7201/mcp"]);
  await h.server.configure({ auth: { bearerTokens: true } }, accessOnly);
  expect((await request(h.app)).status).toBe(401);
  expect(h.statuses.map((item) => item.publicUrl)).toEqual([
    null,
    "https://proxy.example",
    "https://proxy.example",
    null,
    null,
  ]);
});

test("a reload with unsafe persisted settings never starts a listener and cannot be saved again unchanged", async () => {
  const h = fixture(
    {
      enabled: true,
      publicUrl: "http://remote.example",
      tunnelProviderId: "local",
      auth: { bearerTokens: false },
    },
    null,
  );
  await h.server.start();
  expect(h.server.getStatus()).toMatchObject({
    mcpUrls: [],
    publicUrl: null,
    tunnel: {
      providerId: "local",
      state: "error",
      error: "Keep Bearer tokens or OAuth on while a tunnel is set.",
    },
  });
  await expect(h.server.configure({ enabled: true }, owner)).rejects.toMatchObject({
    code: "invalid_config",
  });
  for (const publicUrl of [
    "not an origin",
    "http://remote.example",
    "https://proxy.example/path",
    "https://proxy.example/?q=1",
  ]) {
    await expect(
      h.server.configure({ publicUrl, tunnelProviderId: null }, owner),
    ).rejects.toMatchObject({ code: "invalid_config" });
  }
  expect(h.statuses).toHaveLength(1);
  const repaired = await h.server.configure(
    { publicUrl: "http://localhost:9123", tunnelProviderId: null },
    owner,
  );
  expect(repaired).toMatchObject({
    publicUrl: "http://localhost:9123",
    tunnel: null,
    mcpUrls: ["http://localhost:9123/mcp"],
  });
  expect(h.config()).toEqual({
    enabled: true,
    auth: { bearerTokens: false },
    publicUrl: "http://localhost:9123",
  });
  expect(bind).not.toHaveBeenCalled();
});

test("retries listener and provider failures, keeps a healthy port on reload, and isolates tunnel discovery", async () => {
  const initial = { enabled: true, tunnelProviderId: "edge", auth: { oauth: true } };
  const h = fixture(initial);
  const invalid = new MemoryListener(express(), null);
  bind.mockReturnValueOnce(invalid);
  await h.server.start();
  expect(h.server.getStatus().tunnel).toMatchObject({
    state: "error",
    error: "MCP Server tunnel listener did not expose a TCP port",
  });
  expect(invalid.closeAllConnections).toHaveBeenCalledTimes(1);
  expect(invalid.close).toHaveBeenCalledTimes(1);
  expect(h.tunnels.expose).not.toHaveBeenCalled();
  h.tunnels.expose.mockRejectedValueOnce(new Error("provider offline"));
  const failed = await h.server.configure({ tunnelProviderId: "edge" }, networkOnly);
  expect(failed.tunnel).toMatchObject({ state: "error", url: null, error: "provider offline" });
  expect(h.listener(0).close).toHaveBeenCalledTimes(1);
  const ready = await h.reload(initial);
  expect(ready.tunnel).toEqual({
    providerId: "edge",
    state: "ready",
    stability: "stable",
    url: "https://edge.example",
    detail: null,
    error: null,
  });
  const listener = h.listener(1);
  expect(listener.listen).toHaveBeenCalledWith(0, "127.0.0.1", expect.any(Function));
  expect(h.tunnels.expose).toHaveBeenLastCalledWith({
    id: "mcp-server",
    providerId: "edge",
    host: "127.0.0.1",
    port: 42001,
    label: "MCP Server",
    slug: "paseo-mcp",
    waitForReady: false,
  });
  const saved = await h.server.configure({ publicUrl: "https://edge.example/" }, networkOnly);
  expect(saved.mcpUrls).toEqual(["https://edge.example/mcp", `${local}/mcp`]);
  expect(h.tunnels.expose).toHaveBeenCalledTimes(2);
  const legacy = await request(listener.app, "/mcp/agents");
  expect(legacy.status).toBe(404);
  expect(legacy.json()).toEqual({ error: "not_found" });
  const info = await request(listener.app, metadata, {
    method: "GET",
    headers: { host: "unrelated.example" },
  });
  expect(info.status).toBe(200);
  expect(info.json()).toMatchObject({
    resource: "https://edge.example/mcp",
    authorization_servers: ["https://edge.example"],
  });
  expect(
    (await request(h.app, metadata, { method: "GET", headers: { host: "unrelated.example" } }))
      .status,
  ).toBe(421);
  const detached = await h.server.configure({ enabled: false, publicUrl: null }, networkOnly);
  expect(detached).toMatchObject({
    enabled: false,
    publicUrl: null,
    mcpUrls: [],
    tunnel: { state: "closed", providerId: "edge", url: null },
  });
  expect(listener.closeAllConnections).toHaveBeenCalledTimes(1);
  expect(listener.close).toHaveBeenCalledTimes(1);
  expect(h.tunnels.getExposure("mcp-server")).toBeNull();
});

test("discards stale provider events and releases the orphan before a replacement is advertised", async () => {
  const h = fixture({ enabled: true, tunnelProviderId: "blue" });
  await h.server.start();
  const blue = h.tunnels.getExposure("mcp-server");
  if (!blue) throw new Error("Expected an active exposure");
  const count = h.statuses.length;
  h.tunnels.publish({
    type: "exposure.changed",
    exposure: { ...blue, id: "service-proxy", url: "https://wrong.example" },
  });
  h.tunnels.publish({
    type: "exposure.changed",
    exposure: { ...blue, providerId: "other", url: "https://wrong.example" },
  });
  expect(h.statuses).toHaveLength(count);
  h.tunnels.end();
  expect(h.server.getStatus()).toMatchObject({
    mcpUrls: [`${local}/mcp`],
    tunnel: { state: "error", error: "provider disconnected", url: null, stability: null },
  });
  const replacement = await h.server.configure({ tunnelProviderId: "green" }, networkOnly);
  expect(h.listener(0).close).toHaveBeenCalledTimes(1);
  expect(h.listener(0).close).toHaveBeenCalledBefore(h.listener(1).listen);
  expect(replacement.mcpUrls).toEqual(["https://green.example/mcp", `${local}/mcp`]);
  h.tunnels.publish({ type: "exposure.changed", exposure: blue });
  expect(h.server.getStatus()).toEqual(replacement);
  h.tunnels.close.mockRejectedValueOnce(new Error("provider unavailable on shutdown"));
  await h.stop();
  expect(h.listener(1).close).toHaveBeenCalledTimes(1);
  expect(h.listener(1).closeAllConnections).toHaveBeenCalledTimes(1);
  expect(h.tunnels.subscriptions.size).toBe(0);
  h.tunnels.publish({ type: "providers.changed" });
  expect(h.tunnels.expose).toHaveBeenCalledTimes(2);
});

test("a stop during startup deactivates routes before the pending listen callback and never exposes its port", async () => {
  const h = fixture({ enabled: true, tunnelProviderId: "late", auth: { oauth: true } });
  let signal: (ready: () => void) => void = () => {
    throw new Error("Missing listener barrier");
  };
  const listening = new Promise<() => void>((resolve) => {
    signal = resolve;
  });
  const delayed = new MemoryListener(express(), 43001);
  delayed.listen.mockImplementationOnce((_port, _host, ready) => {
    signal(ready);
  });
  bind.mockReturnValueOnce(delayed);
  const startup = h.server.start();
  const ready = await listening;
  const shutdown = h.stop();
  const inactive = await request(h.app);
  ready();
  await Promise.all([startup, shutdown]);
  expect(inactive.status).toBe(404);
  expect(inactive.json()).toEqual({ error: "not_found" });
  expect(h.tunnels.expose).not.toHaveBeenCalled();
  expect(delayed.closeAllConnections).toHaveBeenCalledTimes(1);
  expect(delayed.close).toHaveBeenCalledTimes(1);
  expect(h.tunnels.subscriptions.size).toBe(0);
});

test("a rejected reconciliation and a failed tool factory do not poison the next application or request", async () => {
  const h = fixture({
    enabled: false,
    auth: { bearerTokens: false, defaultPermissions: ["daemon.read"] },
  });
  await h.server.start();
  h.tunnels.getExposure.mockImplementationOnce(() => {
    throw new Error("provider snapshot unavailable");
  });
  await expect(h.server.configure({ enabled: true }, owner)).rejects.toThrow(
    "provider snapshot unavailable",
  );
  expect(h.config().enabled).toBe(true);
  expect(h.statuses.map((item) => item.enabled)).toEqual([false]);
  expect((await request(h.app)).status).toBe(404);
  await h.server.configure({ enabled: true }, networkOnly);
  h.create.mockImplementationOnce(() => {
    throw new Error("temporary initialization error");
  });
  const failed = await request(h.app);
  expect(failed.status).toBe(500);
  expect(failed.json()).toEqual({
    jsonrpc: "2.0",
    id: null,
    error: { code: -32603, message: "Internal MCP server error" },
  });
  const recovered = await request(h.app);
  expect(recovered.status).toBe(200);
  expect(recovered.text).toContain('"name":"inspect_scope"');
  expect(h.statuses.map((item) => item.enabled)).toEqual([false, true]);
  expect(h.create.mock.calls).toEqual([[["daemon.read"]], [["daemon.read"]]]);
});

test("failed OAuth storage is retryable, code limits reset on disable and expired codes free capacity", async () => {
  const h = fixture({ enabled: true });
  await h.server.start();
  expect(() => h.server.createApprovalCode([], owner)).toThrow(
    "Turn on OAuth before creating an approval code.",
  );
  await h.server.configure({ auth: { oauth: true } }, accessOnly);
  const write = vi.spyOn(h.database, "write");
  write.mockImplementationOnce(() => {
    throw new Error("temporary storage failure");
  });
  expect(() => h.server.createApprovalCode(["daemon.read"], owner)).toThrow(
    "Sign-in is unavailable. See the daemon log.",
  );
  write.mockRestore();
  expect(() => h.server.createApprovalCode(["workspace.read"], accessOnly)).toThrow(
    "You cannot grant permissions you do not hold: workspace.read.",
  );
  const codes = Array.from({ length: 10 }, () =>
    h.server.createApprovalCode(["daemon.read"], owner),
  );
  expect(codes.map((entry) => entry.expiresAt)).toEqual(
    Array.from({ length: 10 }, () => "2026-12-30T10:10:00.000Z"),
  );
  expect(() => h.server.createApprovalCode([], owner)).toThrow(
    expect.objectContaining({
      code: "limit_reached",
      message: "At most 10 approval codes can be open. Wait for one to expire.",
    }),
  );
  await h.server.configure({ enabled: false }, networkOnly);
  await h.server.configure({ enabled: true }, networkOnly);
  for (let i = 0; i < 10; i++) {
    expect(h.server.createApprovalCode([], owner).expiresAt).toBe("2026-12-30T10:10:00.000Z");
  }
  h.advance(600_000);
  expect(h.server.createApprovalCode([], owner).expiresAt).toBe("2026-12-30T10:20:00.000Z");
});

test("a rejected overgrant leaves an OAuth approval pending until denial, and disable cancels the next browser session", async () => {
  const h = fixture({ enabled: true, auth: { oauth: true } });
  await h.server.start();
  const callback = "https://client.example/callback";
  const registration = await request(h.app, "/oauth/register", {
    body: { client_name: "Offline IDE", redirect_uris: [callback] },
  });
  expect(registration.status).toBe(201);
  const client = z.object({ client_id: z.string() }).parse(registration.json());
  function requireApprovals(access: McpServerAccess) {
    if (access.approvals === undefined) {
      throw new Error("OAuth-enabled MCP Server omitted approvals from its access snapshot");
    }
    return access.approvals;
  }
  const events: string[][] = [];
  h.server.subscribeAccess((access) => {
    events.push(requireApprovals(access).map((item) => item.id));
  });
  async function begin(state: string) {
    const query = new URLSearchParams({
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: callback,
      code_challenge: "f".repeat(43),
      code_challenge_method: "S256",
      resource: `${local}/mcp`,
      state,
    });
    const browser = await request(h.app, `/oauth/authorize?${query}`, { method: "GET" });
    expect(browser.status).toBe(303);
    const location = z.string().startsWith("/oauth/authorize/pending/").parse(browser.location);
    const approvals = requireApprovals(h.server.getAccess());
    expect(approvals).toHaveLength(1);
    const [pending] = approvals;
    if (!pending) throw new Error("Expected a pending browser approval");
    expect(pending).toMatchObject({
      clientName: "Offline IDE",
      redirectHost: "client.example",
      createdAt: instant,
      expiresAt: "2026-12-30T10:03:00.000Z",
    });
    return { location, id: pending.id };
  }
  const first = await begin("first");
  expect(() =>
    h.server.decideApproval(
      first.id,
      { kind: "approve", permissions: ["workspace.read"] },
      accessOnly,
    ),
  ).toThrow("You cannot grant permissions you do not hold: workspace.read.");
  expect(events).toEqual([[first.id]]);
  h.server.decideApproval(first.id, { kind: "deny" }, accessOnly);
  expect(events).toEqual([[first.id], []]);
  const rejected = await request(h.app, first.location, { method: "GET" });
  expect(rejected.status).toBe(303);
  const redirect = new URL(z.string().parse(rejected.location));
  expect(redirect.origin + redirect.pathname).toBe(callback);
  expect(redirect.searchParams.get("error")).toBe("access_denied");
  expect(redirect.searchParams.get("state")).toBe("first");
  // Reading the denial consumes the browser entry, a second access change after deciding.
  expect(events.splice(0)).toEqual([[first.id], [], []]);
  const second = await begin("second");
  await h.server.configure({ enabled: false }, networkOnly);
  expect(h.server.getAccess()).toEqual({ approvals: [], credentials: [] });
  expect(events).toEqual([[second.id], []]);
  expect(() => h.server.decideApproval(second.id, { kind: "deny" }, owner)).toThrow(
    expect.objectContaining({ code: "approval_not_found" }),
  );
  await h.server.configure({ enabled: true }, networkOnly);
  expect((await request(h.app, second.location, { method: "GET" })).status).toBe(410);
});

test("a credential limit failure publishes no phantom access and revocation frees exactly one slot", async () => {
  const h = fixture({ enabled: true });
  await h.server.start();
  const issue = (label: string) =>
    h.server.createToken({
      label,
      permissions: ["workspace.read"],
      grantor: owner,
      expiresAt: null,
    });
  const first = await issue("initial");
  for (let index = 1; index < 200; index++) await issue(`reader-${index}`);
  const counts: number[] = [];
  h.server.subscribeAccess((event) => {
    counts.push(event.credentials.length);
  });
  await expect(issue("overflow")).rejects.toMatchObject({
    code: "limit_reached",
    message: "MCP Server keeps at most 200 tokens and sign-ins. Revoke one first.",
  });
  expect(counts).toEqual([]);
  expect(await h.server.revoke(first.credential.id)).toBe(true);
  const replacement = await issue("replacement");
  await expect(issue("still full")).rejects.toMatchObject({ code: "limit_reached" });
  expect(counts).toEqual([199, 200]);
  expect((await request(h.app, "/mcp", bearer(first.token))).status).toBe(401);
  expect((await request(h.app, "/mcp", bearer(replacement.token))).status).toBe(200);
  expect(h.create.mock.calls).toEqual([[["workspace.read"]]]);
  await h.stop();
  expect(await h.server.revoke(replacement.credential.id)).toBe(true);
  expect(counts).toEqual([199, 200, 200]);
});
