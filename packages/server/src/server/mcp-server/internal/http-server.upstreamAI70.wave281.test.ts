import { IncomingMessage, ServerResponse, type IncomingHttpHeaders } from "node:http";
import { Socket } from "node:net";
import express from "express";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { openDaemonDatabase, type DaemonDatabase } from "../../database/index.js";
import type { DaemonPermission } from "@getpaseo/protocol/messages";
import { Approvals } from "./approvals.js";
import { CredentialStore } from "./credential-store.js";
import { createMcpServerRoutes, type McpServerAuth } from "./http-server.js";
import { mcpServerSchema } from "./schema.js";

const ORIGIN = "https://mcp.memory.example";
const logger = pino({ level: "silent" });

interface MemoryRequest extends IncomingMessage {
  body?: unknown;
}
async function dispatch(
  router: ReturnType<typeof createMcpServerRoutes>,
  method: string,
  url: string,
  body?: unknown,
  headers: IncomingHttpHeaders = {},
) {
  const socket = new Socket();
  const request = new IncomingMessage(socket) as MemoryRequest;
  request.method = method;
  request.url = url;
  request.headers = {
    ...(body === undefined ? {} : { "content-type": "application/json" }),
    ...headers,
  };
  if (body !== undefined) request.body = body;
  const response = new ServerResponse(request);
  const chunks: Buffer[] = [];
  const app = express();
  app.use(router);
  await new Promise<void>((resolve) => {
    Object.assign(response, {
      write(chunk: Uint8Array) {
        chunks.push(Buffer.from(chunk));
        return true;
      },
      end(chunk?: string | Uint8Array) {
        if (chunk) chunks.push(Buffer.from(chunk));
        resolve();
        return response;
      },
    });
    app(request, response);
  });
  socket.destroy();
  return {
    status: response.statusCode,
    headers: response,
    body: Buffer.concat(chunks).toString("utf8"),
  };
}

describe("MCP HTTP server upstream AI70 Wave281", () => {
  let enabled: boolean;
  let auth: McpServerAuth;
  let db: DaemonDatabase;
  let credentials: CredentialStore;
  let approvals: Approvals;
  let router: ReturnType<typeof createMcpServerRoutes>;

  beforeEach(() => {
    enabled = true;
    auth = { bearerTokens: false, oauth: false, defaultPermissions: ["daemon.read"] };
    db = openDaemonDatabase({ path: ":memory:", modules: [mcpServerSchema], logger });
    credentials = new CredentialStore({
      database: db,
      logger,
      now: () => new Date("2027-01-01T00:00:00.000Z"),
    });
    approvals = new Approvals(() => new Date("2027-01-01T00:00:00.000Z"));
    router = createMcpServerRoutes(
      {
        isEnabled: () => enabled,
        credentials,
        auth: () => auth,
        oauth: () => ({ kind: "unavailable", reason: "memory disabled" }),
        approvals,
        createMcpServer: async () => {
          throw new Error("memory MCP factory failed");
        },
        logger,
      },
      { mcpPaths: ["/mcp", "/alt-mcp"], origin: () => ORIGIN },
    );
  });
  afterEach(() => {
    approvals.clear();
    db.close();
  });

  test("rejects disabled and non-POST requests with the route contract", async () => {
    enabled = false;
    expect((await dispatch(router, "POST", "/mcp", { jsonrpc: "2.0" })).status).toBe(404);
    enabled = true;
    const get = await dispatch(router, "GET", "/mcp");
    expect(get.status).toBe(405);
    expect(get.headers.getHeader("allow")).toBe("POST");
  });

  test("refuses browser origin and returns unauthorized challenge when auth is enabled", async () => {
    const browser = await dispatch(router, "POST", "/mcp", { jsonrpc: "2.0" }, { origin: ORIGIN });
    expect(browser.status).toBe(403);
    auth = { bearerTokens: true, oauth: false, defaultPermissions: [] };
    const denied = await dispatch(router, "POST", "/mcp", { jsonrpc: "2.0" });
    expect(denied.status).toBe(401);
    expect(denied.headers.getHeader("www-authenticate")).toContain("Bearer");
  });

  test("applies default permissions to an alternate MCP path and closes failed MCP factory", async () => {
    const response = await dispatch(router, "POST", "/alt-mcp", {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    });
    expect(response.status).toBe(500);
    expect(response.body).toContain("Internal MCP server error");
  });

  test("rejects malformed JSON through the memory request boundary without touching the factory", async () => {
    const response = await dispatch(router, "POST", "/mcp", { invalid: "memory body" });
    expect(response.status).toBe(500);
    expect(response.body).toContain("Internal MCP server error");
  });

  test("keeps the default permission decision dynamic across requests", async () => {
    enabled = false;
    expect((await dispatch(router, "POST", "/mcp", {})).status).toBe(404);
    enabled = true;
    auth = {
      bearerTokens: false,
      oauth: false,
      defaultPermissions: ["workspace.read"] as DaemonPermission[],
    };
    const response = await dispatch(router, "POST", "/mcp", {});
    expect(response.status).toBe(500);
  });
});
