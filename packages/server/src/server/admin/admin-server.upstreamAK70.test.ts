import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import type { OutgoingHttpHeaders } from "node:http";
import type { Express } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTempDir } from "../../test-utils/temp-dir.js";
import { ensureAdminKey, readAdminServerInfo } from "./admin-control.js";
import { startAdminServer } from "./admin-server.js";

const { state } = await vi.hoisted(async () => {
  const { EventEmitter } = await import("node:events");

  class MemoryListenServerImpl extends EventEmitter {
    static readonly instances: MemoryListenServerImpl[] = [];
    readonly host: string;
    readonly port: number;
    closeCalls = 0;

    constructor(host: string, port: number) {
      super();
      this.host = host;
      this.port = port;
      MemoryListenServerImpl.instances.push(this);
    }

    start(): void {
      queueMicrotask(() => this.emit("listening"));
    }

    address(): { address: string; family: string; port: number } {
      return { address: this.host, family: "IPv4", port: this.port };
    }

    close(callback: (error?: Error) => void): void {
      this.closeCalls += 1;
      queueMicrotask(() => callback());
    }
  }

  return {
    MemoryListenServer: MemoryListenServerImpl,
    state: {
      apps: [] as Express[],
      servers: [] as MemoryListenServerImpl[],
      createListenServer: (host: string, port: number) => new MemoryListenServerImpl(host, port),
      failReload: false,
      pairingRequests: [] as Array<{ clientName?: string; role?: string }>,
    },
  };
});

vi.mock("express", async () => {
  const actual = await vi.importActual<{ default: typeof import("express") }>("express");
  const express = actual.default;
  const factory = (...args: Parameters<typeof express>) => {
    const app = express(...args);
    Object.defineProperty(app, "listen", {
      configurable: true,
      value: (port: number, host: string) => {
        const server = state.createListenServer(host, port === 0 ? 43123 : port);
        state.apps.push(app);
        state.servers.push(server);
        server.start();
        return server;
      },
    });
    return app;
  };
  Object.assign(factory, actual.default);
  return { ...actual, default: factory };
});

vi.mock("./admin-daemon.js", () => ({
  withAdminDaemonClient: async (
    _paseoHome: string,
    action: (client: Record<string, (...args: never[]) => Promise<unknown>>) => Promise<unknown>,
  ) =>
    action({
      getDaemonConfig: async () => ({
        config: {
          relay: { enabled: true },
          mcp: { enabled: true, injectIntoAgents: true },
          browserTools: { enabled: false },
          cors: { allowedOrigins: [] },
          app: { baseUrl: "https://app.example.test" },
          metadataGeneration: { providers: [] },
        },
      }),
      getDaemonPairingOffer: async (options?: { clientName?: string; role?: string }) => {
        state.pairingRequests.push(options ?? {});
        return { relayEnabled: true, url: "https://app.example.test/#offer=memory" };
      },
      reloadDaemonConfig: async () => {
        if (state.failReload) throw new Error("synthetic reload failure");
        return {
          appliedPaths: ["app.baseUrl"],
          restartRequiredPaths: [],
          overrideControlledPaths: [],
        };
      },
    }),
}));

interface MemoryResult {
  status: number;
  headers: Record<string, string | string[] | number | undefined>;
  body: string;
}

function appendChunk(chunks: Buffer[], chunk: unknown): void {
  if (typeof chunk === "string") chunks.push(Buffer.from(chunk));
  else if (chunk instanceof Uint8Array) chunks.push(Buffer.from(chunk));
}

async function requestApp(
  app: Express,
  method: string,
  url: string,
  options: { body?: unknown; cookie?: string } = {},
): Promise<MemoryResult> {
  const socket = new Socket();
  const request = new IncomingMessage(socket);
  const body = options.body === undefined ? "" : JSON.stringify(options.body);
  request.method = method;
  request.url = url;
  request.headers = {
    host: "admin.memory",
    ...(body
      ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) }
      : {}),
    ...(options.cookie ? { cookie: options.cookie } : {}),
  };
  request.push(body);
  request.push(null);

  const response = new ServerResponse(request);
  const chunks: Buffer[] = [];
  let ended = false;
  Object.defineProperty(response, "writeHead", {
    value: (statusCode: number, headers?: OutgoingHttpHeaders) => {
      response.statusCode = statusCode;
      if (headers) {
        for (const [key, value] of Object.entries(headers)) {
          if (value !== undefined) response.setHeader(key, value);
        }
      }
      return response;
    },
  });
  Object.defineProperty(response, "write", {
    value: (chunk: unknown) => {
      appendChunk(chunks, chunk);
      return true;
    },
  });
  Object.defineProperty(response, "end", {
    value: (chunk?: unknown, _encoding?: unknown, callback?: () => void) => {
      if (chunk !== undefined) appendChunk(chunks, chunk);
      if (!ended) {
        ended = true;
        response.emit("finish");
      }
      callback?.();
      return response;
    },
  });

  const finished = new Promise<void>((resolve) => response.once("finish", resolve));
  app(request, response);
  await finished;
  return {
    status: response.statusCode,
    headers: response.getHeaders() as Record<string, string | string[] | number | undefined>,
    body: Buffer.concat(chunks).toString("utf8"),
  };
}

function jsonBody(result: MemoryResult): Record<string, unknown> {
  return JSON.parse(result.body) as Record<string, unknown>;
}

function sessionCookie(result: MemoryResult): string {
  const value = result.headers["set-cookie"];
  if (typeof value === "string") return value.split(";", 1)[0];
  if (Array.isArray(value) && typeof value[0] === "string") return value[0].split(";", 1)[0];
  throw new Error("Admin session cookie was not returned");
}

describe("admin server in-memory lifecycle", () => {
  beforeEach(() => {
    state.apps.length = 0;
    state.servers.length = 0;
    state.failReload = false;
    state.pairingRequests.length = 0;
    state.servers.length = 0;
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("starts on the captured listen boundary, reports health, persists status, and closes idempotently", async () => {
    const home = await createTempDir("paseo-admin-memory-");
    const handle = await startAdminServer({
      paseoHome: home,
      listen: { host: "127.0.0.1", port: 0 },
    });

    expect(handle.listen).toEqual({ host: "127.0.0.1", port: 43123 });
    expect(handle.url).toBe("http://127.0.0.1:43123/");
    expect(state.apps).toHaveLength(1);
    expect(state.servers).toHaveLength(1);
    expect(await requestApp(state.apps[0], "GET", "/healthz")).toMatchObject({
      status: 200,
      body: JSON.stringify({ status: "ok" }),
    });

    const info = await readAdminServerInfo(home);
    expect(info?.pid).toBe(process.pid);
    expect(info?.listen).toBe("127.0.0.1:43123");
    expect(info?.url).toBe(handle.url);
    expect(info?.startedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    await handle.close();
    await handle.close();
    expect(state.servers[0].closeCalls).toBe(1);
    expect(await readAdminServerInfo(home)).toBeNull();
  });

  it("exposes authenticated role state and role creation through the real Express handlers", async () => {
    const home = await createTempDir("paseo-admin-memory-");
    const key = await ensureAdminKey(home);
    await startAdminServer({ paseoHome: home, listen: { host: "127.0.0.1", port: 0 } });
    const app = state.apps[0];

    const unauthorized = await requestApp(app, "GET", "/api/roles");
    expect(unauthorized.status).toBe(401);
    expect(jsonBody(unauthorized)).toEqual({ error: "需要登录" });

    const login = await requestApp(app, "POST", "/api/session", { body: { key } });
    expect(login.status).toBe(200);
    expect(jsonBody(login)).toEqual({ ok: true });
    const cookie = sessionCookie(login);
    expect(login.headers["set-cookie"]).toEqual(expect.stringContaining("HttpOnly"));

    const emptyRoles = await requestApp(app, "GET", "/api/roles", { cookie });
    expect(emptyRoles.status).toBe(200);
    expect(jsonBody(emptyRoles)).toEqual({ roles: [] });

    const created = await requestApp(app, "POST", "/api/roles", {
      cookie,
      body: { name: "Memory Alice", role: "admin" },
    });
    expect(created.status).toBe(201);
    expect(jsonBody(created)).toMatchObject({
      url: "https://app.example.test/#offer=memory",
      role: { name: "Memory Alice", role: "admin" },
    });
    expect(state.pairingRequests).toEqual([
      { clientName: "Memory Alice", role: "admin", timeout: 5_000 },
    ]);

    const roles = await requestApp(app, "GET", "/api/roles", { cookie });
    expect(jsonBody(roles)).toMatchObject({ roles: [{ name: "Memory Alice", role: "admin" }] });
  });

  it("returns settings and recovers from a daemon reload failure on the next request", async () => {
    const home = await createTempDir("paseo-admin-memory-");
    const key = await ensureAdminKey(home);
    await startAdminServer({ paseoHome: home, listen: { host: "127.0.0.1", port: 0 } });
    const app = state.apps[0];
    const login = await requestApp(app, "POST", "/api/session", { body: { key } });
    const cookie = sessionCookie(login);

    const settings = await requestApp(app, "GET", "/api/settings", { cookie });
    expect(settings.status).toBe(200);
    expect(jsonBody(settings)).toMatchObject({
      runtimeConfig: { daemon: { relay: { enabled: true }, mcp: { enabled: true } } },
    });

    state.failReload = true;
    const failed = await requestApp(app, "POST", "/api/settings/reload", { cookie });
    expect(failed.status).toBe(502);
    expect(jsonBody(failed)).toEqual({ error: "synthetic reload failure" });

    state.failReload = false;
    const recovered = await requestApp(app, "POST", "/api/settings/reload", { cookie });
    expect(recovered.status).toBe(200);
    expect(jsonBody(recovered)).toMatchObject({
      ok: true,
      reload: { appliedPaths: ["app.baseUrl"] },
      runtimeConfig: { daemon: { relay: { enabled: true } } },
    });
  });
});
