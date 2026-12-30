import { createHash, randomBytes } from "node:crypto";
import { IncomingMessage, ServerResponse, type IncomingHttpHeaders } from "node:http";
import { Socket } from "node:net";
import express from "express";
import { McpServer } from "@modelcontextprotocol/server";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { z } from "zod";
import type { DaemonPermission, McpServerApproval } from "@getpaseo/protocol/messages";
import { openDaemonDatabase, type DaemonDatabase } from "../../database/index.js";
import { Approvals } from "./approvals.js";
import { CredentialStore } from "./credential-store.js";
import {
  createMcpServerRoutes,
  type McpServerAuth,
  type OAuthAvailability,
} from "./http-server.js";
import { OAuthServer } from "./oauth.js";
import { mcpServerSchema } from "./schema.js";

const ORIGIN = "https://mcp.example";
const REDIRECT = "https://client.example/callback";
const logger = pino({ level: "silent" });

function permissionServer(permissions: readonly DaemonPermission[]): McpServer {
  const server = new McpServer(
    { name: "upstream-ae70", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );
  for (const permission of permissions) {
    server.registerTool(
      `tool_${permission.replace(".", "_")}`,
      { description: permission, inputSchema: z.object({}) },
      async () => ({ content: [{ type: "text", text: permission }] }),
    );
  }
  return server;
}

interface MemoryRequest extends IncomingMessage {
  body?: unknown;
}

interface MemoryResponseData {
  status: number;
  headers: ServerResponse;
  body: string;
}

async function dispatch(
  router: ReturnType<typeof createMcpServerRoutes>,
  method: string,
  url: string,
  input: unknown = undefined,
  headers: IncomingHttpHeaders = {},
): Promise<MemoryResponseData> {
  const socket = new Socket();
  const request: MemoryRequest = new IncomingMessage(socket);
  request.method = method;
  request.url = url;
  request.headers = {
    ...(input === undefined
      ? {}
      : { "content-type": "application/json", accept: "application/json, text/event-stream" }),
    ...headers,
  };
  if (input !== undefined) request.body = input;

  const response = new ServerResponse(request);
  const chunks: Buffer[] = [];
  const app = express();
  app.use(router);
  try {
    await new Promise<void>((resolve) => {
      Object.assign(response, {
        write(chunk: Uint8Array) {
          chunks.push(Buffer.from(chunk));
          return true;
        },
        end(chunk?: string | Uint8Array) {
          if (chunk !== undefined) chunks.push(Buffer.from(chunk));
          resolve();
          return response;
        },
      });
      app(request, response);
    });
    return {
      status: response.statusCode,
      headers: response,
      body: Buffer.concat(chunks).toString("utf8"),
    };
  } finally {
    socket.destroy();
  }
}

function json(body: string): Record<string, unknown> {
  const data =
    body
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => line.slice("data: ".length))
      .at(-1) ?? body;
  return z.record(z.string(), z.unknown()).parse(JSON.parse(data));
}

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

function registeredClientId(body: string, clientName: string): string {
  const registration = z
    .object({
      client_id: z.string().regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u),
      client_name: z.literal(clientName),
      redirect_uris: z.tuple([z.literal(REDIRECT)]),
      token_endpoint_auth_method: z.literal("none"),
      grant_types: z.tuple([z.literal("authorization_code")]),
      response_types: z.tuple([z.literal("code")]),
    })
    .parse(json(body));
  return registration.client_id;
}

function onlyApproval(approvals: Approvals): McpServerApproval {
  const entries = approvals.list();
  if (entries.length !== 1 || entries[0] === undefined) {
    throw new Error(`Expected exactly one pending approval, got ${entries.length}`);
  }
  return entries[0];
}

describe("MCP Server HTTP routes upstream AE70", () => {
  let enabled: boolean;
  let auth: McpServerAuth;
  let nowMs: number;
  let database: DaemonDatabase;
  let credentials: CredentialStore;
  let approvals: Approvals;
  let oauth: OAuthAvailability;
  let router: ReturnType<typeof createMcpServerRoutes>;

  beforeEach(() => {
    enabled = true;
    auth = { bearerTokens: true, oauth: false, defaultPermissions: [] };
    nowMs = Date.parse("2026-12-30T00:00:00.000Z");
    const now = () => new Date(nowMs);
    database = openDaemonDatabase({ path: ":memory:", modules: [mcpServerSchema], logger });
    credentials = new CredentialStore({ database, now, logger });
    approvals = new Approvals(now);
    oauth = { kind: "ready", server: new OAuthServer(Buffer.alloc(32, 7), now) };
    router = createMcpServerRoutes(
      {
        isEnabled: () => enabled,
        credentials,
        auth: () => auth,
        oauth: () => oauth,
        approvals,
        createMcpServer: async (permissions) => permissionServer(permissions),
        logger,
      },
      { mcpPaths: ["/mcp"], origin: () => ORIGIN },
    );
  });

  afterEach(() => {
    approvals.clear();
    database.close();
  });

  function issue(permissions: DaemonPermission[], expiresAt: string | null = null) {
    return credentials.issue({
      label: "synthetic client",
      authKind: "token",
      permissions,
      expiresAt,
      redirectHost: null,
    });
  }

  function bearer(token: string): IncomingHttpHeaders {
    return { authorization: `Bearer ${token}` };
  }

  async function listTools(headers: IncomingHttpHeaders = {}) {
    const response = await dispatch(
      router,
      "POST",
      "/mcp",
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      },
      headers,
    );
    const payload = z
      .object({ result: z.object({ tools: z.array(z.object({ name: z.string() })) }) })
      .parse(json(response.body));
    return { response, tools: payload.result.tools };
  }

  test("applies each user's permissions to the real tools/list route", async () => {
    const read = issue(["daemon.read"]);
    const write = issue(["workspace.write"]);

    const first = await listTools(bearer(read.token));
    const second = await listTools(bearer(write.token));

    expect(first.response.status).toBe(200);
    expect(first.tools.map((tool) => tool.name)).toEqual(["tool_daemon_read"]);
    expect(second.response.status).toBe(200);
    expect(second.tools.map((tool) => tool.name)).toEqual(["tool_workspace_write"]);
  });

  test("rejects missing, malformed, expired, and revoked access without falling back", async () => {
    const valid = issue(["daemon.read"]);
    const expiring = issue(["workspace.read"], new Date(nowMs + 1_000).toISOString());

    expect(
      (await dispatch(router, "POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }))
        .status,
    ).toBe(401);
    expect(
      (
        await dispatch(
          router,
          "POST",
          "/mcp",
          { jsonrpc: "2.0", id: 1, method: "tools/list" },
          bearer(`${valid.token}x`),
        )
      ).status,
    ).toBe(401);
    nowMs += 1_000;
    expect(
      (
        await dispatch(
          router,
          "POST",
          "/mcp",
          { jsonrpc: "2.0", id: 1, method: "tools/list" },
          bearer(expiring.token),
        )
      ).status,
    ).toBe(401);
    expect(credentials.revoke(valid.credential.id)).toBe(true);
    const revoked = await dispatch(
      router,
      "POST",
      "/mcp",
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      bearer(valid.token),
    );
    expect(revoked.status).toBe(401);
    expect(json(revoked.body)).toMatchObject({ error: "invalid_token" });
  });

  test("closes disabled routes and restores them with valid access", async () => {
    const token = issue(["daemon.read"]);
    enabled = false;
    expect(
      (
        await dispatch(
          router,
          "POST",
          "/mcp",
          { jsonrpc: "2.0", id: 1, method: "tools/list" },
          bearer(token.token),
        )
      ).status,
    ).toBe(404);

    enabled = true;
    const restored = await listTools(bearer(token.token));
    expect(restored.response.status).toBe(200);
    expect(restored.tools.map((tool) => tool.name)).toEqual(["tool_daemon_read"]);
  });

  test("uses default permissions only when both auth methods are off", async () => {
    auth = { bearerTokens: false, oauth: false, defaultPermissions: ["workspace.read"] };

    const anonymous = await listTools();
    const presented = await listTools(bearer("pmcp_not-a-real-token"));

    expect(anonymous.tools.map((tool) => tool.name)).toEqual(["tool_workspace_read"]);
    expect(presented.tools.map((tool) => tool.name)).toEqual(["tool_workspace_read"]);
  });

  test("requires a valid POST and refuses browser-origin requests", async () => {
    const token = issue(["daemon.read"]);
    const get = await dispatch(router, "GET", "/mcp", undefined, bearer(token.token));
    expect(get.status).toBe(405);
    expect(get.headers.getHeader("allow")).toBe("POST");

    const browser = await dispatch(
      router,
      "POST",
      "/mcp",
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { origin: "https://browser.example", ...bearer(token.token) },
    );
    expect(browser.status).toBe(403);
    expect(json(browser.body)).toMatchObject({ error: "forbidden" });
  });

  test("approves a pending OAuth request and redirects the app", async () => {
    auth = { bearerTokens: false, oauth: true, defaultPermissions: [] };
    const clientName = "Approved App";
    const registration = await dispatch(router, "POST", "/oauth/register", {
      client_name: clientName,
      redirect_uris: [REDIRECT],
    });
    expect(registration.status).toBe(201);
    const clientId = registeredClientId(registration.body, clientName);
    const { challenge } = pkce();
    const query = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "approved-state",
      resource: `${ORIGIN}/mcp`,
    });

    const started = await dispatch(router, "GET", `/oauth/authorize?${query}`);
    expect(started.status).toBe(303);
    const pendingLocation = started.headers.getHeader("location");
    expect(pendingLocation).toMatch(/^\/oauth\/authorize\/pending\/[A-Za-z0-9_-]{43}$/u);
    const pendingPath = String(pendingLocation);
    const approval = onlyApproval(approvals);
    expect(approval).toMatchObject({ clientName, redirectHost: "client.example" });
    approvals.decide(approval.id, { kind: "approve", permissions: ["daemon.read"] });

    const completed = await dispatch(router, "GET", pendingPath);
    expect(completed.status).toBe(303);
    const returned = new URL(String(completed.headers.getHeader("location")));
    expect(returned.hostname).toBe("client.example");
    expect(returned.searchParams.get("state")).toBe("approved-state");
    expect(returned.searchParams.get("code")).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  });

  test("denies an OAuth request and emits no authorization code", async () => {
    auth = { bearerTokens: false, oauth: true, defaultPermissions: [] };
    const clientName = "Denied App";
    const registration = await dispatch(router, "POST", "/oauth/register", {
      client_name: clientName,
      redirect_uris: [REDIRECT],
    });
    expect(registration.status).toBe(201);
    const clientId = registeredClientId(registration.body, clientName);
    const { challenge } = pkce();
    const query = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "denied-state",
      resource: `${ORIGIN}/mcp`,
    });
    const started = await dispatch(router, "GET", `/oauth/authorize?${query}`);
    expect(started.status).toBe(303);
    const pendingLocation = started.headers.getHeader("location");
    expect(pendingLocation).toMatch(/^\/oauth\/authorize\/pending\/[A-Za-z0-9_-]{43}$/u);
    const pendingPath = String(pendingLocation);
    const approval = onlyApproval(approvals);
    expect(approval).toMatchObject({ clientName, redirectHost: "client.example" });
    approvals.decide(approval.id, { kind: "deny" });

    const completed = await dispatch(router, "GET", pendingPath);
    expect(completed.status).toBe(303);
    const returned = new URL(String(completed.headers.getHeader("location")));
    expect(returned.searchParams.get("error")).toBe("access_denied");
    expect(returned.searchParams.get("code")).toBeNull();
  });
});
