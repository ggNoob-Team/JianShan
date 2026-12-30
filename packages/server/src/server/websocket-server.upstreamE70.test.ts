import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import {
  decodePluginFrame,
  encodePluginInputFrame,
  type PluginFrame,
  PluginFrameOpcode,
} from "@getpaseo/protocol/binary-frames/index";
import { CLIENT_CAPS } from "@getpaseo/protocol/client-capabilities";
import { FrameTransport } from "@getpaseo/protocol/frame-transport";
import pino from "pino";
import { expect, onTestFinished, test, vi } from "vitest";
import { createTestProjectConfigStore } from "../test-utils/project-config-store.js";
import { createTempDirSync } from "../test-utils/temp-dir.js";
import type { AgentManager } from "./agent/agent-manager.js";
import { AgentStorage } from "./agent/agent-storage.js";
import type { ProviderSnapshotManager } from "./agent/provider-snapshot-manager.js";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import type { CheckoutDiffManager } from "./checkout-diff-manager.js";
import type { DaemonConfigStore } from "./daemon-config-store.js";
import { FileObserver } from "./file-explorer/observer.js";
import {
  type SessionEventSubscription,
  type SessionInboundMessage,
  type SessionOutboundMessage,
  type WorkspaceSetupSnapshot,
  type WSHelloMessage,
  WSOutboundMessageSchema,
} from "./messages.js";
import { createPluginClientId } from "./plugins/plugin-session-identity.js";
import { BufferedPluginSubscription } from "./plugins/runtime-subscription.js";
import type { SessionOptions } from "./session.js";
import { createStub } from "./test-utils/class-mocks.js";
import {
  type ExternalSocketMetadata,
  VoiceAssistantWebSocketServer,
  type WebSocketLike,
} from "./websocket-server.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import { MAX_PHYSICAL_SOCKET_BUFFERED_BYTES } from "./websocket/physical-socket.js";

// The peer emits the same events as the relay socket. Keep the server's frame transport,
// inbound validation, Session and delivery ownership intact.
class MemorySocket extends EventEmitter implements WebSocketLike {
  readyState = 1;
  bufferedAmount = 0;
  readonly messages: SessionOutboundMessage[] = [];
  readonly closes: Array<{ code: number; reason: string }> = [];

  send(data: string | Uint8Array | ArrayBuffer, callback?: (error?: Error) => void) {
    if (typeof data !== "string") throw new Error("Unexpected binary frame");
    const envelope = WSOutboundMessageSchema.parse(JSON.parse(data));
    if (envelope.type !== "session") throw new Error(`Unexpected envelope: ${envelope.type}`);
    this.messages.push(envelope.message);
    callback?.();
  }

  close(code = 1000, reason = "") {
    this.closes.push({ code, reason });
    this.readyState = 3;
    this.emit("close", code, reason);
  }

  async hello(message: WSHelloMessage) {
    this.emit("message", JSON.stringify(message));
    await setImmediate();
    expect(this.messages.splice(0)).toMatchObject([
      {
        type: "status",
        payload: { status: "server_info", serverId: "test-host", protocolVersion: 1 },
      },
    ]);
  }

  request(message: SessionInboundMessage) {
    this.emit("message", JSON.stringify({ type: "session", message }));
  }

  async observe(events: SessionEventSubscription[], notifications = false) {
    this.request({
      type: "session.events.set_subscription.request",
      requestId: "events",
      events,
      notifications,
    });
    await setImmediate();
    const replies = this.messages.splice(0);
    const reply = replies[0];
    if (reply?.type !== "session.events.set_subscription.response" || !reply.payload.subscriptionId)
      throw new Error(`Missing event subscription: ${JSON.stringify(replies)}`);
    const { subscriptionId } = reply.payload;
    expect(replies).toEqual([
      {
        type: "session.events.set_subscription.response",
        payload: { requestId: "events", subscriptionId },
      },
    ]);
    return subscriptionId;
  }

  async release(subscriptionId: string) {
    this.request({ type: "subscription.release.request", requestId: "release", subscriptionId });
    await setImmediate();
    expect(this.messages.splice(0)).toEqual([
      { type: "subscription.release.response", payload: { requestId: "release", subscriptionId } },
    ]);
  }

  async clients(options: { observe?: boolean; includeInternal?: boolean } = {}) {
    this.request({ type: "daemon.clients.list.request", requestId: "clients", ...options });
    await setImmediate();
    const replies = this.messages.splice(0);
    expect(replies).toMatchObject([
      { type: "daemon.clients.list.response", payload: { requestId: "clients" } },
    ]);
    const reply = replies[0];
    if (reply?.type !== "daemon.clients.list.response") throw new Error("Expected client listing");
    return reply.payload;
  }
}

type PluginPort = NonNullable<SessionOptions["pluginRuntime"]>;

interface SocketOptions {
  startPaused?: boolean;
  subscribePluginRpc?: PluginPort["subscribePluginRpc"];
}

function setup(invokePluginRpc?: PluginPort["invokePluginRpc"], settings: SocketOptions = {}) {
  const paseoHome = createTempDirSync("ws-session-");
  const logger = pino({ level: "silent" });
  const workspaceFileObserver = new FileObserver();
  const projectConfigStore = createTestProjectConfigStore();
  const agents = createStub<AgentManager>({
    subscribe: () => () => {},
    onStop: () => () => {},
    setQueuedFollowUpHook: () => {},
    setAgentAttentionCallback: () => {},
    getMetricsSnapshot: () => ({
      total: 0,
      subscriptionCount: 0,
      byLifecycle: {},
      withActiveForegroundTurn: 0,
      timelineStats: { totalItems: 0, maxItemsPerAgent: 0 },
    }),
  } satisfies Partial<AgentManager>);
  const config = createStub<DaemonConfigStore>({
    onApply: () => () => {},
    onChange: () => () => {},
  } satisfies Partial<DaemonConfigStore>);
  const diff = createStub<CheckoutDiffManager>({
    getMetrics: () => ({
      checkoutDiffTargetCount: 0,
      checkoutDiffSubscriptionCount: 0,
      checkoutDiffWatcherCount: 0,
      checkoutDiffFallbackRefreshTargetCount: 0,
    }),
    dispose: async () => {},
  } satisfies Partial<CheckoutDiffManager>);
  const providers = createStub<ProviderSnapshotManager>({
    supportsConfigRequiredProvider: () => false,
    destroy: () => {},
  } satisfies Partial<ProviderSnapshotManager>);
  const pushes: Parameters<SessionOptions["pushNotifications"]["send"]>[] = [];
  const plugins: Partial<PluginPort> = {
    invokePluginRpc,
    subscribePluginRpc: settings.subscribePluginRpc,
  };
  // The HTTP server is never bound; only the public in-process socket entry points are used.
  const server = new VoiceAssistantWebSocketServer(
    createServer(),
    logger,
    "test-host",
    agents,
    new AgentStorage(join(paseoHome, "agents"), logger),
    createStub<SessionOptions["downloadTokenStore"]>({}),
    paseoHome,
    config,
    null,
    { workspaceFileObserver, projectConfigStore, startPaused: settings.startPaused },
    createStub<SessionOptions["workspaceAutoName"]>({}),
    createWorkspaceRuntimeStore(),
    undefined,
    undefined,
    undefined,
    undefined,
    "0.22.4-test",
    undefined,
    undefined,
    undefined,
    createStub<SessionOptions["scheduleService"]>({}),
    diff,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    providers,
    undefined,
    undefined,
    undefined,
    undefined,
    invokePluginRpc || settings.subscribePluginRpc ? createStub<PluginPort>(plugins) : undefined,
    undefined,
    undefined,
    undefined,
    createStub<SessionOptions["pushNotifications"]>({
      async send(...args) {
        pushes.push(args);
      },
    } satisfies Pick<SessionOptions["pushNotifications"], "send">),
  );
  let shutdown: Promise<void> | undefined;
  function close() {
    shutdown ??= server.close();
    return shutdown;
  }
  onTestFinished(async () => {
    try {
      await close();
    } finally {
      vi.useRealTimers();
      projectConfigStore.dispose();
      workspaceFileObserver.dispose();
    }
  });
  async function connect(
    clientId: string,
    extra: Partial<WSHelloMessage> = {},
    metadata?: ExternalSocketMetadata,
    socket: MemorySocket = new MemorySocket(),
  ) {
    await server.attachExternalSocket(socket, metadata, {
      principalId: "owner",
      permissions: OWNER_PERMISSIONS,
    });
    await socket.hello({
      type: "hello",
      protocolVersion: 1,
      clientId,
      clientType: "browser",
      capabilities: { [CLIENT_CAPS.ownedSubscriptions]: true },
      ...extra,
    });
    return socket;
  }
  return { server, connect, close, pushes };
}

test("client observation follows physical sockets through grace, resume, expiry and a new routed session", async () => {
  const { server, connect } = setup();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
  const monitor = await connect("monitor");
  const { sessions, subscriptionId } = await monitor.clients({ observe: true });
  if (!subscriptionId) throw new Error("Missing observation ID");
  expect(sessions).toMatchObject([
    { deviceKey: "client:owner:monitor", isCurrentSession: true, socketCount: 1 },
  ]);
  const phone = await connect(
    "phone",
    {
      clientType: "mobile",
      clientInfo: { name: "Studio phone", platform: "ios" },
      appVersion: "1.0",
    },
    { transport: "relay" },
  );
  const [original] = (await phone.clients()).sessions;
  if (!original) throw new Error("Missing phone session");
  expect(original).toMatchObject({
    deviceKey: "client:owner:phone",
    isCurrentSession: true,
    clientType: "mobile",
    appVersion: "1.0",
    transport: "relay",
    name: "Studio phone",
    platform: "ios",
    socketCount: 1,
  });
  const remote = { ...original, isCurrentSession: false };
  const changed = (peers: typeof sessions) => ({
    type: "daemon.clients.changed",
    payload: { subscriptionId, sessions: [...sessions, ...peers] },
  });
  await vi.advanceTimersByTimeAsync(100);
  expect(monitor.messages.splice(0)).toEqual([changed([remote])]);

  const second = await connect("phone", { clientType: "mobile" }, { transport: "relay" });
  await vi.advanceTimersByTimeAsync(100);
  expect(monitor.messages.splice(0)).toEqual([changed([{ ...remote, socketCount: 2 }])]);
  phone.close();
  await setImmediate();
  await vi.advanceTimersByTimeAsync(100);
  expect(monitor.messages.splice(0)).toEqual([changed([remote])]);
  second.close();
  await setImmediate();
  await vi.advanceTimersByTimeAsync(89_999);
  expect(monitor.messages.splice(0)).toEqual([changed([{ ...remote, socketCount: 0 }])]);

  const resumed = await connect(
    "phone",
    { clientInfo: { name: "Studio desktop", platform: "linux" }, appVersion: "2.0" },
    { transport: "hub" },
  );
  const updated = {
    ...remote,
    name: "Studio desktop",
    platform: "linux",
    appVersion: "2.0",
    clientType: "browser",
    transport: "hub",
  } as const;
  await vi.advanceTimersByTimeAsync(100);
  expect(monitor.messages.splice(0)).toEqual([changed([updated])]);
  expect(server.listSessions()).toHaveLength(2);
  resumed.close();
  await setImmediate();
  await vi.advanceTimersByTimeAsync(90_100);
  expect(monitor.messages.splice(0)).toEqual([
    changed([{ ...updated, socketCount: 0 }]),
    changed([]),
  ]);
  expect(server.listSessions()).toHaveLength(1);

  const routed = await connect(
    "phone",
    { routed: true, clientType: "mobile" },
    { transport: "relay" },
  );
  const [rebuilt] = (await routed.clients()).sessions;
  if (!rebuilt) throw new Error("Missing rebuilt session");
  expect(rebuilt.sessionId).not.toBe(original.sessionId);
  expect(rebuilt).toMatchObject({
    deviceKey: original.deviceKey,
    appVersion: null,
    name: null,
    platform: null,
    socketCount: 1,
    isCurrentSession: true,
  });
  await vi.advanceTimersByTimeAsync(100);
  expect(monitor.messages.splice(0)).toEqual([changed([{ ...rebuilt, isCurrentSession: false }])]);
  routed.close();
  await setImmediate();
  await vi.advanceTimersByTimeAsync(100);
  expect(monitor.messages).toEqual([changed([])]);
  expect(server.listSessions().map((session) => session.getSessionId())).toEqual([
    sessions[0]?.sessionId,
  ]);
});

test("overlapping requests with the same ID stay socket-local, including an error and a late reply after replacement", async () => {
  let finish!: (value: string) => void;
  const paused = new Promise<string>((resolve) => {
    finish = resolve;
  });
  const calls: Parameters<PluginPort["invokePluginRpc"]>[] = [];
  const { connect, server } = setup(async (...args) => {
    calls.push(args);
    if (args[1] === "render") return paused;
    if (args[1] === "missing") throw new Error("Document unavailable");
    return { page: 3 };
  });
  const slow = await connect("window");
  const sibling = await connect("window");
  const request = {
    type: "plugin.rpc.invoke.request",
    pluginId: "preview",
    requestId: "same",
    method: "render",
    input: { page: 1 },
  } satisfies SessionInboundMessage;
  slow.request(request);
  sibling.request({ ...request, method: "missing", input: { page: 2 } });
  await setImmediate();
  expect(calls).toEqual([
    ["preview", "render", { page: 1 }],
    ["preview", "missing", { page: 2 }],
  ]);
  expect(slow.messages).toEqual([]);
  expect(sibling.messages.splice(0)).toEqual([
    {
      type: "rpc_error",
      payload: {
        requestId: "same",
        requestType: request.type,
        code: "handler_error",
        error: "Request failed: Document unavailable",
      },
    },
  ]);
  slow.emit("error", new Error("Transport lost"));
  await setImmediate();
  slow.close(1006, "Transport lost");
  await setImmediate();
  const replacement = await connect("window");
  replacement.request({ ...request, method: "current", input: { page: 3 } });
  await setImmediate();
  expect(replacement.messages.splice(0)).toEqual([
    { type: "plugin.rpc.invoke.response", payload: { requestId: "same", output: { page: 3 } } },
  ]);
  finish("stale render");
  await setImmediate();
  expect(server.listSessions()).toHaveLength(1);
  expect(slow.messages).toEqual([]);
  expect(replacement.messages).toEqual([]);
  expect(sibling.messages).toEqual([]);
  expect((await sibling.clients()).sessions).toMatchObject([
    { deviceKey: "client:owner:window", socketCount: 2, isCurrentSession: true },
  ]);
});

test("plugin connections have distinct lifetimes even with the same ID, and pending peers are closed on shutdown", async () => {
  const { connect, server, close } = setup();
  const viewer = await connect("viewer");
  const first = new MemorySocket();
  const second = new MemorySocket();
  const pluginId = "preview";
  const hello = {
    type: "hello",
    clientId: createPluginClientId(pluginId),
    clientType: "cli",
    protocolVersion: 1,
    capabilities: { [CLIENT_CAPS.ownedSubscriptions]: true },
  } satisfies WSHelloMessage;
  const old = await server.attachPluginSocket(pluginId, first);
  await first.hello(hello);
  const current = await server.attachPluginSocket(pluginId, second);
  await second.hello(hello);
  const [firstSession] = (await first.clients()).sessions;
  const [secondSession] = (await second.clients()).sessions;
  if (!firstSession || !secondSession) throw new Error("Missing plugin sessions");
  expect(firstSession.sessionId).not.toBe(secondSession.sessionId);
  expect((await viewer.clients()).sessions).toMatchObject([{ deviceKey: "client:owner:viewer" }]);
  expect((await viewer.clients({ includeInternal: true })).sessions).toEqual([
    expect.objectContaining({ deviceKey: "client:owner:viewer", isCurrentSession: true }),
    { ...firstSession, isCurrentSession: false },
    { ...secondSession, isCurrentSession: false },
  ]);
  first.close();
  await old.closed;
  expect((await viewer.clients({ includeInternal: true })).sessions).toMatchObject([
    { deviceKey: "client:owner:viewer" },
    { sessionId: secondSession.sessionId, name: pluginId, socketCount: 1 },
  ]);
  const pending = new MemorySocket();
  const opening = await server.attachPluginSocket("notes", pending);
  await close();
  await Promise.all([current.closed, opening.closed]);
  expect([viewer.closes, second.closes, pending.closes]).toEqual(
    Array.from({ length: 3 }, () => [{ code: 1000, reason: "" }]),
  );
  expect(server.listSessions()).toEqual([]);
  await expect(server.attachPluginSocket(pluginId, new MemorySocket())).rejects.toThrow(
    "Cannot attach plugin session while shutting down: preview",
  );
  const late = new MemorySocket();
  await server.attachExternalSocket(late);
  expect(late.closes).toEqual([{ code: 1001, reason: "Server shutting down" }]);
});

// A second FrameTransport is the in-memory client. It must reassemble a complete
// value before the plugin codec or the JSON session decoder can see it.
class ChunkedPeer extends MemorySocket {
  readonly maxFrameBytes = 96;
  readonly binary: PluginFrame[] = [];
  readonly receivedSizes: number[] = [];
  readonly sentSizes: number[] = [];
  private readonly transport = new FrameTransport({
    frameBytes: this.maxFrameBytes,
    send: (frame) => {
      if (typeof frame !== "string") this.sentSizes.push(frame.byteLength);
      this.emit("message", frame);
    },
    deliver: (frame) => {
      if (typeof frame === "string") {
        super.send(frame);
        return;
      }
      const decoded = decodePluginFrame(frame);
      if (!decoded) throw new Error("Expected a complete plugin frame");
      this.binary.push(decoded);
    },
  });
  constructor() {
    super();
    this.transport.enabled = true;
    this.once("close", () => this.transport.close());
  }
  override send(data: string | Uint8Array | ArrayBuffer, callback?: (error?: Error) => void) {
    if (typeof data !== "string") this.receivedSizes.push(data.byteLength);
    this.transport.receive(data instanceof ArrayBuffer ? new Uint8Array(data) : data);
    callback?.();
  }
  async invoke(requestId: string, method: string, payload: Uint8Array) {
    await this.transport.send(
      encodePluginInputFrame({ requestId, pluginId: "preview", method, payload }),
    );
    await setImmediate();
  }
}

const binaryCapabilities = {
  [CLIENT_CAPS.ownedSubscriptions]: true,
  [CLIENT_CAPS.pluginBinaryPayloads]: true,
  [CLIENT_CAPS.binaryChunkingV1]: true,
};

test("chunked plugin input is delivered once, with the failure and the retried binary output confined to their originating socket", async () => {
  const calls: Parameters<PluginPort["invokePluginRpc"]>[] = [];
  const { connect, server } = setup(async (...args) => {
    calls.push(args);
    const [, method, bytes] = args;
    if (!(bytes instanceof Uint8Array)) throw new Error("Expected plugin bytes");
    if (method === "thumbnail" && calls.length === 1) throw new Error("Preview still rendering");
    return method === "length" ? { bytes: bytes.length } : bytes.toReversed();
  });
  const left = new ChunkedPeer();
  const right = new ChunkedPeer();
  await connect("shared", { capabilities: binaryCapabilities }, { transport: "relay" }, left);
  await connect("shared", { capabilities: binaryCapabilities }, undefined, right);
  const input = Uint8Array.from({ length: 320 }, (_, index) => index % 256);
  await left.invoke("draw", "thumbnail", input);
  expect(left.messages.splice(0)).toEqual([
    {
      type: "rpc_error",
      payload: {
        requestId: "draw",
        requestType: "plugin.rpc.invoke.request",
        code: "handler_error",
        error: "Request failed: Preview still rendering",
      },
    },
  ]);
  expect(left.binary).toEqual([]);
  expect(right.messages).toEqual([]);
  left.sentSizes.length = 0;
  left.receivedSizes.length = 0;
  const other = Uint8Array.of(0, 1, 255);
  await Promise.all([
    left.invoke("draw", "thumbnail", input),
    right.invoke("draw", "length", other),
  ]);
  expect(left.sentSizes).toEqual([96, 96, 96, 96, 7]);
  expect(left.receivedSizes).toEqual([96, 96, 96, 54]);
  expect(left.binary).toEqual([
    {
      opcode: PluginFrameOpcode.Output,
      requestId: "draw",
      payload: input.toReversed(),
    },
  ]);
  expect(left.messages).toEqual([]);
  expect(right.binary).toEqual([]);
  expect(right.messages).toEqual([
    { type: "plugin.rpc.invoke.response", payload: { requestId: "draw", output: { bytes: 3 } } },
  ]);
  expect(calls).toEqual([
    ["preview", "thumbnail", Buffer.from(input)],
    ["preview", "length", Buffer.from(other)],
    ["preview", "thumbnail", Buffer.from(input)],
  ]);
  expect(server.listSessions()).toHaveLength(1);
});

function pluginFeed() {
  const buffer = new BufferedPluginSubscription();
  let releases = 0;
  const subscription: ReturnType<PluginPort["subscribePluginRpc"]> = {
    ready: Promise.resolve(),
    attach: (sink) => buffer.attach(sink),
    release() {
      releases++;
      buffer.released();
    },
  };
  return { subscription, buffer, releases: () => releases };
}

async function watchPlugin(socket: MemorySocket, method: string) {
  socket.request({
    type: "plugin.rpc.subscribe.request",
    requestId: "watch",
    pluginId: "preview",
    method,
    input: { page: 1 },
  });
  await setImmediate();
  const replies = socket.messages.splice(0);
  const reply = replies[0];
  if (reply?.type !== "plugin.rpc.subscribe.response")
    throw new Error(`Expected stream acknowledgement: ${JSON.stringify(replies)}`);
  const { subscriptionId } = reply.payload;
  expect(replies).toEqual([
    { type: "plugin.rpc.subscribe.response", payload: { subscriptionId, requestId: "watch" } },
  ]);
  return subscriptionId;
}

test("backpressure disconnects only the stalled physical stream; the shared session resumes without inheriting stale subscriptions", async () => {
  const blocked = pluginFeed();
  const live = pluginFeed();
  const retry = pluginFeed();
  const feeds = [blocked, live, retry];
  const { connect, server, close } = setup(undefined, {
    subscribePluginRpc() {
      const feed = feeds.shift();
      if (!feed) throw new Error("Unexpected stream");
      return feed.subscription;
    },
  });
  const first = new ChunkedPeer();
  const second = new ChunkedPeer();
  await connect("renderer", { capabilities: binaryCapabilities }, undefined, first);
  await connect("renderer", { capabilities: binaryCapabilities }, undefined, second);
  const [session] = server.listSessions();
  if (!session) throw new Error("Missing renderer session");
  const oldId = await watchPlugin(first, "image");
  const otherId = await watchPlugin(second, "progress");
  expect(oldId).not.toBe(otherId);
  expect(session.delivery.registrationCount).toBe(2);
  first.bufferedAmount = MAX_PHYSICAL_SOCKET_BUFFERED_BYTES;
  blocked.buffer.event(Uint8Array.of(1, 2));
  live.buffer.event({ percent: 40 });
  await setImmediate();
  expect(first.closes).toEqual([{ code: 1000, reason: "" }]);
  expect(first.binary).toEqual([]);
  expect(first.messages).toEqual([]);
  expect(second.closes).toEqual([]);
  expect(second.messages.splice(0)).toEqual([
    { type: "plugin.rpc.event", payload: { subscriptionId: otherId, event: { percent: 40 } } },
  ]);
  expect([blocked.releases(), live.releases()]).toEqual([1, 0]);
  const resumed = new ChunkedPeer();
  await connect("renderer", { capabilities: binaryCapabilities }, { transport: "relay" }, resumed);
  expect(server.listSessions().map((current) => current.getSessionId())).toEqual([
    session.getSessionId(),
  ]);
  expect(session.delivery.sourceRegistrationCount(resumed)).toBe(0);
  const currentId = await watchPlugin(resumed, "image");
  expect(currentId).not.toBe(oldId);
  blocked.buffer.event(Uint8Array.of(9));
  const image = new Uint8Array(225).fill(91);
  retry.buffer.event(image);
  live.buffer.closed("Preview complete");
  await setImmediate();
  expect(resumed.binary).toEqual([
    { opcode: PluginFrameOpcode.Event, subscriptionId: currentId, payload: image },
  ]);
  expect(resumed.messages).toEqual([]);
  expect(second.binary).toEqual([]);
  expect(second.messages).toEqual([
    { type: "plugin.rpc.closed", payload: { subscriptionId: otherId, error: "Preview complete" } },
  ]);
  expect(session.delivery.registrationCount).toBe(1);
  await close();
  expect([blocked.releases(), live.releases(), retry.releases()]).toEqual([1, 1, 1]);
  expect(session.delivery.registrationCount).toBe(0);
});

function setupState(status: WorkspaceSetupSnapshot["status"], log: string): WorkspaceSetupSnapshot {
  return {
    status,
    error: status === "failed" ? log : null,
    detail: {
      type: "worktree_setup",
      worktreePath: "/offline/editor",
      branchName: "editor",
      log,
      commands: [],
    },
  };
}

async function observeSetup(
  socket: MemorySocket,
  workspaceId: string,
  expected: WorkspaceSetupSnapshot | null,
) {
  socket.request({ type: "workspace.setup.subscribe.request", requestId: "setup", workspaceId });
  await setImmediate();
  const replies = socket.messages.splice(0);
  const reply = replies[0];
  if (reply?.type !== "workspace.setup.subscribe.response" || !reply.payload.subscriptionId)
    throw new Error(`Missing setup acknowledgement: ${JSON.stringify(replies)}`);
  const { subscriptionId } = reply.payload;
  expect(replies).toEqual([
    {
      type: "workspace.setup.subscribe.response",
      payload: { requestId: "setup", workspaceId, subscriptionId, snapshot: expected },
    },
  ]);
  return subscriptionId;
}

test("workspace setup snapshots outlive disconnect, but per-workspace observers must be opened again", async () => {
  const { server, connect } = setup();
  const capabilities = {
    [CLIENT_CAPS.ownedSubscriptions]: true,
    [CLIENT_CAPS.workspaceSetupObservation]: true,
  };
  const publish = (workspaceId: string, snapshot: WorkspaceSetupSnapshot) =>
    server.broadcast({
      type: "session",
      message: { type: "workspace_setup_progress", payload: { workspaceId, ...snapshot } },
    });
  const preparing = setupState("running", "Preparing");
  const failed = setupState("failed", "Build cache unavailable");
  const retry = setupState("running", "Retrying");
  const done = setupState("completed", "Ready");
  publish("editor", preparing);
  const one = await connect("workbench", { capabilities });
  const two = await connect("workbench", { capabilities });
  const editorId = await observeSetup(one, "editor", preparing);
  const docsId = await observeSetup(two, "docs", null);
  publish("editor", failed);
  publish("docs", done);
  await setImmediate();
  expect(one.messages.splice(0)).toEqual([
    {
      type: "workspace_setup_progress",
      payload: { subscriptionId: editorId, workspaceId: "editor", ...failed },
    },
  ]);
  expect(two.messages.splice(0)).toEqual([
    {
      type: "workspace_setup_progress",
      payload: { subscriptionId: docsId, workspaceId: "docs", ...done },
    },
  ]);
  one.close();
  await setImmediate();
  publish("editor", retry);
  const replacement = await connect("workbench", { capabilities });
  const newId = await observeSetup(replacement, "editor", retry);
  expect(newId).not.toBe(editorId);
  await two.release(docsId);
  publish("docs", preparing);
  publish("editor", done);
  await setImmediate();
  expect(replacement.messages.splice(0)).toEqual([
    {
      type: "workspace_setup_progress",
      payload: { workspaceId: "editor", subscriptionId: newId, ...done },
    },
  ]);
  expect(one.messages).toEqual([]);
  expect(two.messages).toEqual([]);
  await replacement.release(newId);
  expect(server.listSessions().map((current) => current.delivery.registrationCount)).toEqual([0]);
});

test("script and capability subscriptions on sibling windows filter updates independently through release and reconnect", async () => {
  const { server, connect } = setup();
  const panel = await connect("tabs");
  const settings = await connect("tabs");
  const other = await connect("elsewhere");
  const scriptId = await panel.observe(["script_status_update"]);
  const infoId = await settings.observe(["status.server_info"]);
  const voice = {
    dictation: { enabled: true, reason: "" },
    voice: { enabled: false, reason: "No local voice model" },
  };
  server.updateServerCapabilities({ voice });
  server.updateServerCapabilities({ voice: { ...voice } });
  const status = {
    type: "script_status_update",
    payload: {
      workspaceId: "editor",
      scripts: [
        {
          type: "service",
          scriptName: "preview",
          hostname: "preview",
          port: 4100,
          lifecycle: "running",
          health: "healthy",
          proxyUrl: null,
          exitCode: null,
          terminalId: "preview-1",
        },
      ],
    },
  } satisfies SessionOutboundMessage;
  server.publishScriptStatusUpdate(status);
  await setImmediate();
  expect(panel.messages.splice(0)).toEqual([
    { type: status.type, payload: { ...status.payload, subscriptionId: scriptId } },
  ]);
  expect(settings.messages.splice(0)).toMatchObject([
    {
      type: "status",
      payload: {
        status: "server_info",
        serverId: "test-host",
        capabilities: { voice },
        subscriptionId: infoId,
      },
    },
  ]);
  expect(other.messages).toEqual([]);
  await panel.release(scriptId);
  settings.close();
  await setImmediate();
  server.publishScriptStatusUpdate(status);
  server.publishSpeechReadiness(null);
  const fresh = await connect("tabs");
  const freshId = await fresh.observe(["script_status_update"]);
  const stopped = {
    type: "script_status_update",
    payload: { workspaceId: "editor", scripts: [] },
  } satisfies SessionOutboundMessage;
  server.publishScriptStatusUpdate(stopped);
  await setImmediate();
  expect(fresh.messages).toEqual([
    { type: stopped.type, payload: { ...stopped.payload, subscriptionId: freshId } },
  ]);
  expect([settings.messages, panel.messages, other.messages]).toEqual([[], [], []]);
});

test("notification focus, passive subscriptions and offline fallback follow the physical client, not its retained session", async () => {
  const { connect, server, pushes } = setup();
  vi.useFakeTimers({ toFake: ["Date"] });
  const lastActivityAt = "2026-12-02T12:00:00.000Z";
  vi.setSystemTime(new Date(lastActivityAt));
  const active = await connect("windows");
  const passive = await connect("windows");
  const activeId = await active.observe(["plugin.notification"], true);
  const passiveId = await passive.observe(["plugin.notification"]);
  const heartbeat = {
    type: "client_heartbeat",
    deviceType: "web",
    focusedAgentId: "reviewer",
    focusedTerminalId: null,
    lastActivityAt,
    appVisible: true,
  } satisfies SessionInboundMessage;
  active.request(heartbeat);
  passive.request(heartbeat);
  await setImmediate();
  const notice = {
    pluginId: "review",
    title: "Review finished",
    body: "The notes are ready",
    open: { type: "agent", agentId: "reviewer" },
    data: { page: 3 },
  } as const;
  const event = (subscriptionId: string, notificationId: string, shouldNotify: boolean) => ({
    type: "plugin.notification",
    payload: { ...notice, notificationId, subscriptionId, serverId: "test-host", shouldNotify },
  });
  expect(server.sendPluginNotification({ ...notice, notificationId: "reading" })).toEqual({
    status: "suppressed",
    reason: "focused",
  });
  await setImmediate();
  expect(active.messages.splice(0)).toEqual([event(activeId, "reading", false)]);
  expect(passive.messages.splice(0)).toEqual([event(passiveId, "reading", false)]);
  active.request({ ...heartbeat, focusedAgentId: "other" });
  await setImmediate();
  expect(server.sendPluginNotification({ ...notice, notificationId: "changed" })).toEqual({
    status: "delivered",
  });
  await setImmediate();
  expect(active.messages.splice(0)).toEqual([event(activeId, "changed", true)]);
  expect(passive.messages.splice(0)).toEqual([event(passiveId, "changed", false)]);
  expect(pushes).toEqual([]);
  active.close();
  await setImmediate();
  const resumed = await connect("windows");
  expect(server.sendPluginNotification({ ...notice, notificationId: "away" })).toEqual({
    status: "delivered",
  });
  await setImmediate();
  expect(pushes).toEqual([
    [
      {
        title: notice.title,
        body: notice.body,
        data: {
          kind: "plugin",
          serverId: "test-host",
          pluginId: notice.pluginId,
          notificationId: "away",
          open: notice.open,
          data: notice.data,
        },
      },
      { kind: "plugin", pluginId: notice.pluginId },
    ],
  ]);
  expect(passive.messages).toEqual([event(passiveId, "away", false)]);
  expect(resumed.messages).toEqual([]);
  expect(active.messages).toEqual([]);
});

test("an early plugin can observe startup while a timed-out hello leaves no session and a later client connects normally", async () => {
  const { connect, server } = setup(undefined, { startPaused: true });
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const blocked = new MemorySocket();
  await server.attachExternalSocket(blocked);
  expect(blocked.closes).toEqual([{ code: 1001, reason: "Server shutting down" }]);
  const plugin = new MemorySocket();
  const startup = await server.attachPluginSocket("startup", plugin);
  await plugin.hello({
    type: "hello",
    clientId: createPluginClientId("startup"),
    clientType: "cli",
    protocolVersion: 1,
    capabilities: { [CLIENT_CAPS.ownedSubscriptions]: true },
  });
  const roster = await plugin.clients({ observe: true });
  expect(roster.sessions).toMatchObject([
    { name: "startup", clientType: "cli", socketCount: 1, isCurrentSession: true },
  ]);
  server.beginAcceptingConnections();
  const pending = new MemorySocket();
  await server.attachExternalSocket(pending);
  await vi.advanceTimersByTimeAsync(14999);
  expect(pending.closes).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(pending.closes).toEqual([{ code: 4001, reason: "Hello timeout" }]);
  expect(plugin.messages).toEqual([]);
  const client = await connect("workspace");
  const { sessions } = await client.clients();
  expect(sessions).toMatchObject([
    { deviceKey: "client:owner:workspace", socketCount: 1, isCurrentSession: true },
  ]);
  await vi.advanceTimersByTimeAsync(100);
  expect(plugin.messages).toEqual([
    {
      type: "daemon.clients.changed",
      payload: {
        subscriptionId: roster.subscriptionId,
        sessions: [...roster.sessions, { ...sessions[0], isCurrentSession: false }],
      },
    },
  ]);
  plugin.close();
  await startup.closed;
  expect(server.listSessions().map((current) => current.getSessionId())).toEqual([
    sessions[0]?.sessionId,
  ]);
});

test("shutdown times out a non-draining socket once and discards a sibling's pending reconnect grace", async () => {
  class SlowCloseSocket extends MemorySocket {
    terminations = 0;
    override close(code = 1000, reason = "") {
      this.readyState = 2;
      this.closes.push({ code, reason });
    }
    terminate() {
      this.terminations++;
      this.readyState = 3;
      this.emit("close", 1006, "transport closed");
    }
  }
  const { server, connect, close } = setup();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const retained = await connect("retained");
  const slow = new SlowCloseSocket();
  await connect("draining", {}, undefined, slow);
  await slow.observe(["script_status_update"]);
  retained.close();
  await setImmediate();
  const sessions = server.listSessions();
  expect(sessions).toHaveLength(2);
  const shutdown = close();
  await setImmediate();
  expect(slow.closes).toEqual([{ code: 1000, reason: "" }]);
  await vi.advanceTimersByTimeAsync(999);
  expect(slow.terminations).toBe(0);
  await vi.advanceTimersByTimeAsync(1);
  await shutdown;
  expect(slow.terminations).toBe(1);
  expect(sessions.map((current) => current.delivery.registrationCount)).toEqual([0, 0]);
  expect(server.listSessions()).toEqual([]);
  await vi.advanceTimersByTimeAsync(90000);
  expect(slow.terminations).toBe(1);
  expect(retained.closes).toEqual([{ code: 1000, reason: "" }]);
});
