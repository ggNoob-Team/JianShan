import { expect, test, vi } from "vitest";
import { CLIENT_CAPS } from "@getpaseo/protocol/client-capabilities";
import {
  AgentSnapshotPayloadSchema,
  SessionInboundMessageSchema,
} from "@getpaseo/protocol/messages";
import type {
  ServerInfoStatusPayload,
  SessionInboundMessage,
  SessionOutboundMessage,
} from "@getpaseo/protocol/messages";
import type { ObservationRequest } from "./connection/legacy.js";
import { ConnectionSubscriptions } from "./connection/index.js";
import { LegacySubscriptions } from "./connection/legacy.js";

const codec = {
  parseInbound: (value: unknown) => SessionInboundMessageSchema.parse(value),
  parseAgentSnapshot: (value: unknown) => AgentSnapshotPayloadSchema.parse(value),
  matchesBrowserRegistration: () => false,
};

function legacyInfo(overrides: Partial<ServerInfoStatusPayload> = {}): ServerInfoStatusPayload {
  return {
    status: "server_info",
    serverId: "legacy-server",
    hostname: null,
    version: "0.1.0",
    features: {
      ownedSubscriptions: false,
      workspaceMultiplicity: false,
      selectiveAgentTimeline: false,
      explicitEventSubscriptions: false,
    },
    ...overrides,
  };
}

test("legacy subscriptions synthesize local readiness for broadcast timeline hosts", async () => {
  const sent: ObservationRequest[] = [];
  const connection = new ConnectionSubscriptions({
    release: vi.fn(async () => {}),
    failed: vi.fn(),
    send: async (message) => {
      sent.push(message);
    },
    codec,
  });
  connection.restore(legacyInfo(), { [CLIENT_CAPS.ownedSubscriptions]: true });

  const updates: SessionOutboundMessage[] = [];
  const handle = connection.observeRequest<{ requestId: string; agentIds: string[] }>(
    { type: "agent.timeline.set_subscription.request", agentIds: ["agent-2", "agent-1"] },
    async (_query, accept) => {
      throw new Error(`unexpected request ${String(accept)}`);
    },
  );
  handle.subscribe({ snapshot: () => {}, update: (message) => updates.push(message) });
  const snapshot = await handle.ready;
  expect(snapshot.requestId).toMatch(/^legacy:/);
  expect(snapshot.agentIds).toEqual(["agent-2", "agent-1"]);
  expect(handle.subscriptionId).toBe(snapshot.requestId);
  await handle.release();
  expect(sent).toEqual([]);
  expect(updates).toEqual([]);
});

test("legacy subscriptions translate terminal observations and release the last terminal listener", async () => {
  const sent: ObservationRequest[] = [];
  const subscriptions = new ConnectionSubscriptions({
    release: async () => {},
    failed: () => {},
    send: async (message) => {
      sent.push(message);
    },
    codec,
  });
  subscriptions.restore(legacyInfo(), {});
  const query = { type: "subscribe_terminals_request" as const, cwd: "/repo", workspaceId: "ws-1" };
  const accepted: Array<{ subscriptionId: string; requestId: string }> = [];
  const handle = subscriptions.observeRequest<{ subscriptionId: string; requestId: string }>(
    query,
    async (request, accept) => {
      expect(request).toEqual({
        type: "subscribe_terminals_request",
        cwd: "/repo",
        workspaceId: "ws-1",
      });
      const value = { subscriptionId: "server-terminal", requestId: "server-request" };
      accept(value);
      return value;
    },
  );
  const snapshot = await handle.ready;
  accepted.push(snapshot);
  expect(handle.subscriptionId).toMatch(/^legacy:/);
  await handle.release();
  expect(sent).toEqual([
    {
      type: "unsubscribe_terminals_request",
      cwd: "/repo",
      workspaceId: "ws-1",
    },
  ]);
  expect(accepted).toEqual([
    { subscriptionId: expect.stringMatching(/^legacy:/), requestId: "server-request" },
  ]);
});

test("legacy request adapters convert workspace and checkout requests and finish cleanly", async () => {
  const sent: ObservationRequest[] = [];
  const legacy = new LegacySubscriptions(
    legacyInfo(),
    async (message) => {
      sent.push(message);
    },
    undefined,
    codec,
  );
  const checkoutRequest: SessionInboundMessage = {
    type: "checkout.diff.get.request",
    requestId: "checkout-1",
    cwd: "/repo",
    compare: { mode: "base", baseRef: "main" },
  };
  const preparedCheckout = legacy.prepareRequest(checkoutRequest);
  expect(preparedCheckout.message.type).toBe("subscribe_checkout_diff_request");
  await preparedCheckout.finish();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ type: "unsubscribe_checkout_diff_request" });
});

test("owned subscriptions use the host release path and survive capability restoration", async () => {
  const released: string[] = [];
  const connection = new ConnectionSubscriptions({
    release: async (id) => {
      released.push(id);
    },
    failed: () => {},
    send: async () => {},
    codec,
  });
  connection.restore(
    { ...legacyInfo(), features: { ownedSubscriptions: true } },
    {
      [CLIENT_CAPS.ownedSubscriptions]: true,
    },
  );
  const handle = connection.observeRequest<{ subscriptionId: string; value: number }>(
    { type: "fs.file.subscribe.request", cwd: "/repo", path: "file.txt" },
    async (_request, accept) => {
      const snapshot = { subscriptionId: "owned-1", value: 1 };
      accept(snapshot);
      return snapshot;
    },
  );
  await expect(handle.ready).resolves.toEqual({ subscriptionId: "owned-1", value: 1 });
  await handle.release();
  expect(released).toEqual(["owned-1"]);
  connection.disconnected();
  expect(
    connection.owns({
      type: "agent_update",
      payload: { kind: "remove", agentId: "agent-1", subscriptionId: "owned-1", seq: 1 },
    }),
  ).toBe(false);
});
