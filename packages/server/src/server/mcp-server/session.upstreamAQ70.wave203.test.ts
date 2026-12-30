import { McpServer } from "@modelcontextprotocol/server";
import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";
import type {
  DaemonPermission,
  SessionInboundMessage,
  SessionOutboundMessage,
} from "@getpaseo/protocol/messages";

import { OWNER_PERMISSIONS } from "../authorization/index.js";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import type { DaemonMcpServerConfig } from "../persisted-config.js";
import { TunnelManager } from "../tunnels/manager.js";
import { mcpServerSchema, PaseoMcpServer } from "./index.js";
import { McpServerSession } from "./session.js";
import { SessionDelivery } from "../session/owned-subscriptions/index.js";

interface Harness {
  database: DaemonDatabase;
  mcpServer: PaseoMcpServer;
  delivery: SessionDelivery;
  session: McpServerSession;
  emitted: SessionOutboundMessage[];
}

const permission = "daemon.read" satisfies DaemonPermission;

function createHarness(permissions: readonly DaemonPermission[] = OWNER_PERMISSIONS): Harness {
  let config: DaemonMcpServerConfig = {};
  const database = openDaemonDatabase({
    path: ":memory:",
    modules: [mcpServerSchema],
    logger: pino({ level: "silent" }),
  });
  const mcpServer = new PaseoMcpServer({
    database,
    config: {
      read: () => config,
      update: async (change) => {
        config = change(config);
      },
    },
    getDaemonAddress: () => null,
    tunnels: new TunnelManager(),
    createMcpServer: () => new McpServer({ name: "session-test", version: "1" }),
    logger: pino({ level: "silent" }),
  });
  const emitted: SessionOutboundMessage[] = [];
  const delivery = new SessionDelivery((_source, message) => {
    emitted.push(message);
  });
  const session = new McpServerSession(
    mcpServer,
    delivery,
    (message) => emitted.push(message),
    () => permissions,
  );
  return { database, mcpServer, delivery, session, emitted };
}

async function dispatch(harness: Harness, message: SessionInboundMessage): Promise<void> {
  await harness.delivery.request(undefined, message, async () => {
    await harness.session.dispatch(message);
  });
}

const harnesses: Harness[] = [];

afterEach(async () => {
  await Promise.all(
    harnesses.splice(0).map(async ({ delivery, mcpServer, database }) => {
      await delivery.close();
      await mcpServer.stop();
      database.close();
    }),
  );
});

describe("McpServerSession upstream AQ70 Wave203", () => {
  test("ignores non-MCP messages without touching delivery or emitting a reply", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    const result = harness.session.dispatch({
      type: "ping",
      requestId: "not-mcp",
    });

    expect(result).toBeUndefined();
    expect(harness.emitted).toEqual([]);
    expect(harness.delivery.registrationCount).toBe(0);
  });

  test("returns the current status for a non-observing request", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    await dispatch(harness, {
      type: "mcp_server.get_status.request",
      requestId: "status-1",
      observe: false,
    });

    expect(harness.emitted).toEqual([
      {
        type: "mcp_server.get_status.response",
        payload: {
          requestId: "status-1",
          status: {
            enabled: false,
            tunnel: null,
            publicUrl: null,
            mcpUrls: [],
            auth: {
              bearerTokens: true,
              oauth: false,
              defaultPermissions: [],
            },
          },
        },
      },
    ]);
  });

  test("owns an observing status subscription and stops forwarding after release", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    await dispatch(harness, {
      type: "mcp_server.get_status.request",
      requestId: "status-observe",
      observe: true,
    });
    const response = harness.emitted[0];
    if (response?.type !== "mcp_server.get_status.response") {
      throw new Error("status observation did not return a response");
    }
    const subscriptionId = response.payload.subscriptionId;
    if (!subscriptionId) throw new Error("status observation did not return a subscription id");
    expect(harness.delivery.registrationCount).toBe(1);

    await harness.mcpServer.configure({ enabled: true }, new Set(OWNER_PERMISSIONS));
    expect(harness.emitted).toContainEqual({
      type: "mcp_server.status.changed",
      payload: {
        subscriptionId,
        status: expect.objectContaining({ enabled: true }),
      },
    });
    const emittedBeforeRelease = harness.emitted.length;

    await harness.delivery.close();
    expect(harness.delivery.registrationCount).toBe(0);
    await harness.mcpServer.configure({ enabled: false }, new Set(OWNER_PERMISSIONS));
    expect(harness.emitted).toHaveLength(emittedBeforeRelease);
  });

  test("converts permission failures to the request-scoped RPC error contract", async () => {
    const harness = createHarness([]);
    harnesses.push(harness);

    await dispatch(harness, {
      type: "mcp_server.configure.request",
      requestId: "configure-denied",
      enabled: true,
    });

    expect(harness.emitted).toEqual([
      {
        type: "rpc_error",
        payload: {
          requestId: "configure-denied",
          requestType: "mcp_server.configure.request",
          code: "permission_denied",
          error: "You do not have permission to change MCP Server network settings.",
        },
      },
    ]);
  });

  test("creates a token and rejects approval without an explicit permission selection", async () => {
    const harness = createHarness();
    harnesses.push(harness);

    await dispatch(harness, {
      type: "mcp_server.tokens.create.request",
      requestId: "token-create",
      label: "offline client",
      permissions: [permission],
    });
    expect(harness.emitted[0]).toMatchObject({
      type: "mcp_server.tokens.create.response",
      payload: {
        requestId: "token-create",
        credential: expect.objectContaining({ label: "offline client", permissions: [permission] }),
        token: expect.any(String),
      },
    });

    await dispatch(harness, {
      type: "mcp_server.approvals.decide.request",
      requestId: "approval-invalid",
      approvalId: "approval-1",
      decision: "approve",
    });
    expect(harness.emitted[1]).toEqual({
      type: "rpc_error",
      payload: {
        requestId: "approval-invalid",
        requestType: "mcp_server.approvals.decide.request",
        code: "invalid_config",
        error: "Choose what the app may do.",
      },
    });
  });
});
