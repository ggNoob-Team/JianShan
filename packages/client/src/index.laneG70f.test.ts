import { afterEach, expect, test } from "vitest";
import { z } from "zod";
import { createPaseoClient } from "./index.js";
import type { PaseoAgent } from "./index.js";
import {
  AgentSnapshotPayloadSchema,
  SessionInboundMessageSchema,
} from "@getpaseo/protocol/messages";
import { LegacySubscriptions, type ObservationRequest } from "./connection/legacy.js";
import type {
  ServerInfoStatusPayload,
  SessionInboundMessage,
  SessionOutboundMessage,
} from "@getpaseo/protocol/messages";

type WireData = string | ArrayBuffer | Uint8Array;
type Handler = (event?: unknown) => void;

class MemoryWebSocket {
  static instances: MemoryWebSocket[] = [];
  readyState = 1;
  sent: WireData[] = [];
  onopen: Handler | null = null;
  onmessage: Handler | null = null;
  onclose: Handler | null = null;
  onerror: Handler | null = null;

  constructor(readonly url: string) {
    MemoryWebSocket.instances.push(this);
  }

  send(data: WireData): void {
    this.sent.push(data);
    const frame = parseFrame(data);
    if (frame.message?.type === "subscription.release.request") {
      this.message(
        sessionMessage({
          type: "subscription.release.response",
          payload: {
            requestId: frame.message.requestId,
            subscriptionId: frame.message.subscriptionId,
          },
        }),
      );
    }
  }

  close(): void {
    this.readyState = 3;
  }

  open(): void {
    this.onopen?.();
  }

  message(data: string): void {
    this.onmessage?.({ data });
  }
}

const legacyCodec = {
  parseInbound: (value: unknown) => SessionInboundMessageSchema.parse(value),
  parseAgentSnapshot: (value: unknown) => AgentSnapshotPayloadSchema.parse(value),
  matchesBrowserRegistration: () => false,
};

function sessionMessage(message: object): string {
  return JSON.stringify({ type: "session", message });
}

function parseFrame(data: WireData | undefined): {
  type: string;
  message?: Record<string, unknown>;
} {
  if (typeof data !== "string") throw new Error("Expected text frame");
  return z
    .object({ type: z.string(), message: z.record(z.string(), z.unknown()).optional() })
    .parse(JSON.parse(data));
}

function lastMessage(ws: MemoryWebSocket): Record<string, unknown> {
  const frame = parseFrame(ws.sent.at(-1));
  if (!frame.message) throw new Error("Expected a session message");
  return frame.message;
}

function connectMessage(ws: MemoryWebSocket, features: Record<string, boolean>): void {
  ws.open();
  ws.message(
    sessionMessage({
      type: "status",
      payload: {
        status: "server_info",
        serverId: "server-lane-g70f",
        hostname: null,
        version: "0.14.8",
        features,
      },
    }),
  );
}

function agent(input: Partial<PaseoAgent> = {}): PaseoAgent {
  return {
    id: "agent-lane-g70f",
    provider: "codex",
    cwd: "/repo",
    model: null,
    createdAt: "2026-12-28T00:00:00.000Z",
    updatedAt: "2026-12-28T00:00:00.000Z",
    lastUserMessageAt: null,
    status: "idle",
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsRewindBoth: false,
      supportsRewindConversation: false,
      supportsRewindFiles: false,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: "Lane agent",
    labels: {},
    archivedAt: null,
    ...input,
  };
}

const clients: Array<{ close(): Promise<void> }> = [];
const originalWebSocketDescriptor = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");
afterEach(async () => {
  for (const client of clients.splice(0).toReversed()) await client.close();
  MemoryWebSocket.instances.length = 0;
  if (originalWebSocketDescriptor)
    Object.defineProperty(globalThis, "WebSocket", originalWebSocketDescriptor);
  else Reflect.deleteProperty(globalThis, "WebSocket");
});

async function connectedClient(features: Record<string, boolean> = {}): Promise<{
  client: ReturnType<typeof createPaseoClient>;
  ws: MemoryWebSocket;
}> {
  Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: MemoryWebSocket });
  const client = createPaseoClient({
    url: "ws://lane-g70f.test",
    reconnect: { enabled: false },
  });
  clients.push(client);
  const connecting = client.connect();
  const ws = MemoryWebSocket.instances[0];
  if (!ws) throw new Error("WebSocket was not created");
  connectMessage(ws, { ownedSubscriptions: true, ...features });
  await connecting;
  return { client, ws };
}

test("public agent handles route control calls through the scoped Paseo API", async () => {
  const { client, ws } = await connectedClient();
  const handle = client.agents.ref("agent-lane-g70f");
  expect(handle.id).toBe("agent-lane-g70f");
  expect(handle.address).toEqual({ serverId: "server-lane-g70f", agentId: "agent-lane-g70f" });

  const send = handle.send("inspect the failing path", {
    messageId: "public-message-1",
    activeTurnBehavior: "steer",
  });
  const sendRequest = lastMessage(ws);
  expect(sendRequest).toMatchObject({
    type: "send_agent_message_request",
    agentId: "agent-lane-g70f",
    text: "inspect the failing path",
    messageId: "public-message-1",
    activeTurnBehavior: "steer",
  });
  ws.message(
    sessionMessage({
      type: "send_agent_message_response",
      payload: {
        requestId: sendRequest.requestId,
        agentId: "agent-lane-g70f",
        accepted: true,
        deliveryStatus: "queued",
        error: null,
      },
    }),
  );
  await expect(send).resolves.toBeUndefined();

  const archive = handle.archive();
  const archiveRequest = lastMessage(ws);
  expect(archiveRequest).toMatchObject({
    type: "archive_agent_request",
    agentId: "agent-lane-g70f",
  });
  ws.message(
    sessionMessage({
      type: "agent_archived",
      payload: {
        requestId: archiveRequest.requestId,
        agentId: "agent-lane-g70f",
        archivedAt: "2026-12-28T00:01:00.000Z",
      },
    }),
  );
  await expect(archive).resolves.toEqual({ archivedAt: "2026-12-28T00:01:00.000Z" });

  const detach = handle.detach();
  const detachRequest = lastMessage(ws);
  expect(detachRequest).toMatchObject({
    type: "agent.detach.request",
    agentId: "agent-lane-g70f",
  });
  ws.message(
    sessionMessage({
      type: "agent.detach.response",
      payload: {
        requestId: detachRequest.requestId,
        agentId: "agent-lane-g70f",
        accepted: true,
        error: null,
      },
    }),
  );
  await detach;
});

test("public list subscriptions forward updates and release when the API scope is disposed", async () => {
  const { client, ws } = await connectedClient();
  const agentUpdates: string[] = [];
  const removeAgentListener = client.agents.subscribe((update) => {
    if (update.kind === "upsert") agentUpdates.push(update.agent.id);
  });
  const agentsReady = client.agents.list({ subscribe: {} });
  const agentRequest = lastMessage(ws);
  expect(agentRequest).toMatchObject({ type: "fetch_agents_request", subscribe: {} });
  ws.message(
    sessionMessage({
      type: "fetch_agents_response",
      payload: {
        requestId: agentRequest.requestId,
        subscriptionId: "agents-public-sub",
        entries: [],
        pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
      },
    }),
  );
  const agents = await agentsReady;
  expect(agents.subscriptionId).toBe("agents-public-sub");

  ws.message(
    sessionMessage({
      type: "agent_update",
      payload: { subscriptionId: "agents-public-sub", kind: "upsert", agent: agent() },
    }),
  );
  expect(agentUpdates).toEqual(["agent-lane-g70f"]);

  const workspaceReady = client.workspaces.list({ subscribe: {} });
  const workspaceRequest = lastMessage(ws);
  expect(workspaceRequest).toMatchObject({ type: "fetch_workspaces_request", subscribe: {} });
  ws.message(
    sessionMessage({
      type: "fetch_workspaces_response",
      payload: {
        requestId: workspaceRequest.requestId,
        subscriptionId: "workspaces-public-sub",
        entries: [],
        emptyProjects: [],
        pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
      },
    }),
  );
  const workspaces = await workspaceReady;
  expect(workspaces.subscriptionId).toBe("workspaces-public-sub");

  removeAgentListener();
  const disposal = client.close();
  await disposal;
  const releaseMessages = ws.sent
    .map((data) => parseFrame(data).message)
    .filter(
      (message): message is Record<string, unknown> =>
        message?.type === "subscription.release.request",
    );
  expect(releaseMessages).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ subscriptionId: "agents-public-sub" }),
      expect.objectContaining({ subscriptionId: "workspaces-public-sub" }),
    ]),
  );
  expect(client.getConnectionState()).toEqual({ status: "disposed" });
  await expect(client.agents.list({ subscribe: {} })).rejects.toThrow("Paseo API is disposed");
});

test("host actions use connected-host RPCs and preserve host mutations", async () => {
  const { client, ws } = await connectedClient({ connectedHosts: true });
  const host = {
    registrationId: "registration-1",
    serverId: "host-1",
    label: "Build host",
    source: { id: "source-1", key: "key-1" },
    metadata: {},
    enabled: true,
    status: "online" as const,
    targetDescription: "ws://host.test",
    lastOnlineAt: null,
    nextRetryAt: null,
    error: null,
  };
  const directory = {
    self: { serverId: "server-lane-g70f", label: "Manager" },
    hosts: [host],
    current: { serverId: "server-lane-g70f", registrationId: null, label: "Manager" },
  };

  const listed = client.hosts.list();
  const listRequest = lastMessage(ws);
  expect(listRequest).toMatchObject({ type: "hosts.list.request" });
  ws.message(
    sessionMessage({
      type: "hosts.list.response",
      payload: { requestId: listRequest.requestId, directory },
    }),
  );
  await expect(listed).resolves.toEqual(directory);

  const added = client.hosts.add({ connection: "ws://host.test", label: "Build host" });
  const addRequest = lastMessage(ws);
  expect(addRequest).toMatchObject({
    type: "hosts.add.request",
    input: { connection: "ws://host.test", label: "Build host" },
  });
  ws.message(
    sessionMessage({
      type: "hosts.add.response",
      payload: { requestId: addRequest.requestId, host },
    }),
  );
  await expect(added).resolves.toEqual(host);

  const updated = client.hosts.update("registration-1", { enabled: false, label: "Offline host" });
  const updateRequest = lastMessage(ws);
  expect(updateRequest).toMatchObject({
    type: "hosts.update.request",
    registrationId: "registration-1",
    patch: { enabled: false, label: "Offline host" },
  });
  ws.message(
    sessionMessage({
      type: "hosts.update.response",
      payload: {
        requestId: updateRequest.requestId,
        host: { ...host, enabled: false, label: "Offline host" },
      },
    }),
  );
  await expect(updated).resolves.toMatchObject({ enabled: false, label: "Offline host" });

  const removed = client.hosts.remove("registration-1");
  const removeRequest = lastMessage(ws);
  expect(removeRequest).toMatchObject({
    type: "hosts.remove.request",
    registrationId: "registration-1",
  });
  ws.message(
    sessionMessage({
      type: "hosts.remove.response",
      payload: { requestId: removeRequest.requestId },
    }),
  );
  await removed;
});

test("public creation translates agent options and exposes daemon creation failures", async () => {
  const { client, ws } = await connectedClient({ creationLifecycle: false });
  const created = agent({ id: "created-agent", title: "Created" });
  const creation = client.agents.create({
    config: { provider: "codex/model-x" },
    cwd: "/repo",
    prompt: "Start here",
    title: "Created",
    idempotencyKey: "create-agent-1",
  });
  const request = lastMessage(ws);
  expect(request).toMatchObject({
    type: "create_agent_request",
    config: { provider: "codex", model: "model-x", cwd: "/repo", title: "Created" },
    initialPrompt: "Start here",
  });
  ws.message(
    sessionMessage({
      type: "status",
      payload: {
        status: "agent_created",
        requestId: request.requestId,
        agentId: created.id,
        agent: created,
      },
    }),
  );
  const handle = await creation;
  expect(handle.id).toBe("created-agent");
  expect(handle.current()).toEqual(created);

  const failed = client.agents.create({
    config: { provider: "codex/default" },
    cwd: "/repo",
    idempotencyKey: "create-agent-failed",
  });
  const failedRequest = lastMessage(ws);
  ws.message(
    sessionMessage({
      type: "status",
      payload: {
        status: "agent_create_failed",
        requestId: failedRequest.requestId,
        error: "provider unavailable",
      },
    }),
  );
  await expect(failed).rejects.toThrow("provider unavailable");
});

function legacyServerInfo(): ServerInfoStatusPayload {
  return {
    status: "server_info",
    serverId: "legacy-server-lane-g70f",
    hostname: null,
    version: "0.7.0",
    features: {
      ownedSubscriptions: false,
      workspaceMultiplicity: false,
      selectiveAgentTimeline: false,
      explicitEventSubscriptions: false,
    },
  };
}

test("legacy subscription management rewrites terminal requests and releases local interests", async () => {
  const sent: ObservationRequest[] = [];
  const legacy = new LegacySubscriptions(
    legacyServerInfo(),
    async (message) => {
      sent.push(message);
    },
    undefined,
    legacyCodec,
  );
  const request: SessionInboundMessage = {
    type: "subscribe_terminals_request",
    requestId: "terminal-observation",
    cwd: "/repo",
    workspaceId: "workspace-1",
  };
  const prepared = legacy.prepareRequest(request);
  expect(prepared.message).toEqual(request);
  const changed: SessionOutboundMessage = {
    type: "terminals_changed",
    payload: { cwd: "/repo", workspaceId: "workspace-1", terminals: [] },
  };
  expect(prepared.receive(changed)).toEqual({
    type: "terminals_changed",
    payload: {
      cwd: "/repo",
      workspaceId: "workspace-1",
      terminals: [],
      requestId: "terminal-observation",
    },
  });

  const interest = legacy.start(request);
  expect(legacy.request(interest)).toEqual(request);
  expect(
    legacy.owns({
      type: "terminals_changed",
      payload: { cwd: "/repo", workspaceId: "workspace-1", terminals: [] },
    }),
  ).toBe(true);
  const released = legacy.release(interest.id);
  expect(released).toEqual({
    type: "unsubscribe_terminals_request",
    cwd: "/repo",
    workspaceId: "workspace-1",
  });
  expect(sent).toEqual([]);
});

test("legacy checkout subscriptions transform request/response shapes and send cleanup", async () => {
  const sent: ObservationRequest[] = [];
  const legacy = new LegacySubscriptions(
    legacyServerInfo(),
    async (message) => {
      sent.push(message);
    },
    undefined,
    legacyCodec,
  );
  const request: SessionInboundMessage = {
    type: "checkout.diff.get.request",
    requestId: "diff-request",
    cwd: "/repo",
    compare: { mode: "base", baseRef: "main" },
  };
  const prepared = legacy.prepareRequest(request);
  expect(prepared.message).toMatchObject({
    type: "subscribe_checkout_diff_request",
    cwd: "/repo",
    compare: { mode: "base", baseRef: "main" },
    requestId: "diff-request",
  });
  if (prepared.message.type !== "subscribe_checkout_diff_request")
    throw new Error("Expected a checkout subscription request");
  const subscriptionId = prepared.message.subscriptionId;
  if (!subscriptionId) throw new Error("Expected a legacy checkout subscription ID");
  const response: SessionOutboundMessage = {
    type: "subscribe_checkout_diff_response",
    payload: { requestId: "diff-request", subscriptionId, cwd: "/repo", files: [], error: null },
  };
  expect(prepared.receive(response)).toMatchObject({
    type: "checkout.diff.get.response",
    payload: { requestId: "diff-request", cwd: "/repo", files: [], error: null },
  });
  await prepared.finish();
  expect(sent).toEqual([{ type: "unsubscribe_checkout_diff_request", subscriptionId }]);
});
