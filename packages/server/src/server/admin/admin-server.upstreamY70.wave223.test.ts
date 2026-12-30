import { EventEmitter } from "node:events";
import { afterEach, expect, test, vi } from "vitest";
import { createTempDir } from "../../test-utils/temp-dir.js";

interface FakeResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: unknown;
  status(code: number): FakeResponse;
  setHeader(name: string, value: string): void;
  json(value: unknown): void;
  send(value: unknown): void;
  end(): void;
}

interface FakeRequest {
  method: string;
  path: string;
  headers: Record<string, string | undefined>;
  body: Record<string, unknown>;
  params: Record<string, string>;
}

interface Route {
  method: string;
  path: string;
  handler: (
    req: FakeRequest,
    res: FakeResponse,
    next: (error?: unknown) => void,
  ) => void | Promise<void>;
}

const routes: Route[] = [];
const middlewares: Array<
  (req: FakeRequest, res: FakeResponse, next: (error?: unknown) => void) => void
> = [];

vi.mock("express", () => {
  function express() {
    return {
      disable() {},
      use(
        pathOrHandler: string | ((...args: unknown[]) => unknown),
        handler?: (...args: unknown[]) => unknown,
      ) {
        const middleware = typeof pathOrHandler === "function" ? pathOrHandler : handler;
        if (middleware) middlewares.push(middleware as Route["handler"]);
      },
      get(path: string, handler: Route["handler"]) {
        routes.push({ method: "GET", path, handler });
      },
      post(path: string, handler: Route["handler"]) {
        routes.push({ method: "POST", path, handler });
      },
      put(path: string, handler: Route["handler"]) {
        routes.push({ method: "PUT", path, handler });
      },
      delete(path: string, handler: Route["handler"]) {
        routes.push({ method: "DELETE", path, handler });
      },
      listen(_port: number, _host: string) {
        const server = new EventEmitter() as EventEmitter & {
          address(): { address: string; port: number };
          close(callback: (error?: Error) => void): void;
        };
        server.address = () => ({ address: "127.0.0.1", port: 6769 });
        server.close = (callback) => callback();
        queueMicrotask(() => server.emit("listening"));
        return server;
      },
    };
  }
  express.json = () => (_req: FakeRequest, _res: FakeResponse, next: () => void) => next();
  express.static = () => (_req: FakeRequest, _res: FakeResponse, next: () => void) => next();
  return { default: express };
});

vi.mock("./admin-daemon.js", () => ({
  withAdminDaemonClient: async (
    _home: string,
    action: (client: Record<string, unknown>) => unknown,
  ) =>
    action({
      getDaemonConfig: async () => ({
        config: { relay: { enabled: true }, mcp: { enabled: true, injectIntoAgents: true } },
      }),
      getDaemonPairingOffer: async () => ({
        relayEnabled: true,
        url: "https://fixture.invalid/#offer",
      }),
      reloadDaemonConfig: async () => ({
        appliedPaths: [],
        restartRequiredPaths: [],
        overrideControlledPaths: [],
      }),
    }),
}));

const { startAdminServer } = await import("./admin-server.js");
const { ensureAdminKey } = await import("./admin-control.js");
const handles: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  routes.length = 0;
  middlewares.length = 0;
  await Promise.all(handles.splice(0).map((handle) => handle.close()));
});

function response(): FakeResponse {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    json(value) {
      this.body = value;
    },
    send(value) {
      this.body = value;
    },
    end() {},
  };
}

async function request(method: string, path: string, input: Partial<FakeRequest> = {}) {
  const req: FakeRequest = { method, path, headers: {}, body: {}, params: {}, ...input };
  const res = response();
  const route = routes.find(
    (candidate) =>
      candidate.method === method && (candidate.path === path || candidate.path === "/api/:rest"),
  );
  if (!route) throw new Error(`Missing fake route ${method} ${path}`);
  await route.handler(req, res, (error) => {
    if (error) throw error;
  });
  return res;
}

test("admin server exposes health and session contracts without binding a socket", async () => {
  const home = await createTempDir("paseo-admin-server-upstream-");
  const key = await ensureAdminKey(home);
  const handle = await startAdminServer({
    paseoHome: home,
    listen: { host: "127.0.0.1", port: 0 },
  });
  handles.push(handle);

  const health = await request("GET", "/healthz");
  expect(health.statusCode).toBe(200);
  expect(health.body).toEqual({ status: "ok" });

  const denied = await request("POST", "/api/session", { body: { key: "wrong-key" } });
  expect(denied.statusCode).toBe(401);
  expect(denied.body).toEqual({ error: "管理密钥无效" });

  const login = await request("POST", "/api/session", { body: { key } });
  expect(login.statusCode).toBe(200);
  expect(login.body).toEqual({ ok: true });
  expect(login.headers["set-cookie"]).toMatch(/^paseo_admin_session=/);
  expect(handle.url).toBe("http://127.0.0.1:6769/");
});

test("admin server rejects malformed authenticated payloads and keeps the error contract JSON", async () => {
  const home = await createTempDir("paseo-admin-server-error-");
  const key = await ensureAdminKey(home);
  const handle = await startAdminServer({
    paseoHome: home,
    listen: { host: "127.0.0.1", port: 0 },
  });
  handles.push(handle);
  const login = await request("POST", "/api/session", { body: { key } });
  const cookie = login.headers["set-cookie"]?.split(";")[0];

  const settings = await request("PUT", "/api/settings", {
    headers: { cookie },
    body: { config: "not-an-object" },
  });
  expect(settings.statusCode).toBe(400);
  expect(settings.body).toMatchObject({ error: expect.stringContaining("配置必须是 JSON 对象") });

  const missing = await request("GET", "/api/session", { headers: { cookie } });
  expect(missing.statusCode).toBe(200);
  expect(missing.body).toMatchObject({ authenticated: true });
});
