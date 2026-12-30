import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { setImmediate } from "node:timers/promises";
import { CLIENT_CAPS } from "@getpaseo/protocol/client-capabilities";
import pino from "pino";
import { expect, onTestFinished, test, vi } from "vitest";
import type {
  TerminalActivityListener,
  TerminalActivityTransitionEvent,
  TerminalManager,
} from "../terminal/terminal-manager.js";
import { createTestProjectConfigStore } from "../test-utils/project-config-store.js";
import { createTempDirSync } from "../test-utils/temp-dir.js";
import type {
  AgentAttentionCallback,
  AgentAttentionEvent,
  AgentManager,
  ManagedAgent,
} from "./agent/agent-manager.js";
import type { AgentStorage } from "./agent/agent-storage.js";
import type { ProviderSnapshotManager } from "./agent/provider-snapshot-manager.js";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import type { CheckoutDiffManager } from "./checkout-diff-manager.js";
import type { DaemonConfigStore } from "./daemon-config-store.js";
import { FileObserver } from "./file-explorer/observer.js";
import {
  type SessionEventSubscription,
  type SessionInboundMessage,
  type SessionOutboundMessage,
  type WSHelloMessage,
  WSOutboundMessageSchema,
} from "./messages.js";
import type { SessionOptions } from "./session.js";
import { createStub } from "./test-utils/class-mocks.js";
import { VoiceAssistantWebSocketServer, type WebSocketLike } from "./websocket-server.js";
import { createPersistedWorkspaceRecord, type WorkspaceRegistry } from "./workspace-registry.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";

const now = "2026-12-30T04:10:00.000Z";
const agentId = "b0575e37-e733-40e1-8701-414047a49627";
const workspaceId = "wks_00000000000000a1";
const serverId = "offline-host";
const terminalId = "compiler";
const cwd = "/work/editor";

// Only the transport is in memory. Both the client requests and responses travel through
// the public socket boundary and the session's owned subscription machinery.
class Peer extends EventEmitter implements WebSocketLike {
  readyState = 1;
  bufferedAmount = 0;
  readonly messages: SessionOutboundMessage[] = [];
  send(data: string | Uint8Array | ArrayBuffer, callback?: (error?: Error) => void) {
    if (typeof data !== "string") throw new Error("Unexpected binary delivery");
    const frame = WSOutboundMessageSchema.parse(JSON.parse(data));
    if (frame.type !== "session") throw new Error(`Unexpected envelope: ${frame.type}`);
    this.messages.push(frame.message);
    callback?.();
  }
  close(code = 1000, reason = "") {
    this.readyState = 3;
    this.emit("close", code, reason);
  }
  async request(message: SessionInboundMessage) {
    this.emit("message", JSON.stringify({ type: "session", message }));
    await setImmediate();
  }
  async observe(events: SessionEventSubscription[], notifications = true) {
    await this.request({
      type: "session.events.set_subscription.request",
      requestId: "observe",
      events,
      notifications,
    });
    const reply = this.messages.shift();
    if (reply?.type !== "session.events.set_subscription.response" || !reply.payload.subscriptionId)
      throw new Error(`Subscription failed: ${JSON.stringify(reply)}`);
    expect(reply.payload.requestId).toBe("observe");
    return reply.payload.subscriptionId;
  }
  async release(subscriptionId: string) {
    await this.request({
      type: "subscription.release.request",
      requestId: "release",
      subscriptionId,
    });
    expect(this.messages.splice(0)).toEqual([
      { type: "subscription.release.response", payload: { requestId: "release", subscriptionId } },
    ]);
  }
  async focus(focusedAgentId: string | null, focusedTerminalId: string | null, age = 0) {
    await this.request({
      type: "client_heartbeat",
      deviceType: "web",
      lastActivityAt: new Date(Date.now() - age).toISOString(),
      focusedAgentId,
      focusedTerminalId,
      appVisible: true,
    });
  }
}

function fixture() {
  const paseoHome = createTempDirSync("ws-attention-");
  const workspaceFileObserver = new FileObserver();
  const projectConfigStore = createTestProjectConfigStore();
  const pushes: Parameters<SessionOptions["pushNotifications"]["send"]>[] = [];
  const previews: Parameters<AgentManager["getLastAssistantMessage"]>[] = [];
  const workspace = createPersistedWorkspaceRecord({
    workspaceId,
    projectId: null,
    cwd,
    kind: "directory",
    displayName: "Editor",
    createdAt: now,
    updatedAt: now,
  });
  const workspaces = createStub<WorkspaceRegistry>({
    get: async (id) => (id === workspaceId ? workspace : null),
    peekSync: (id) => (id === workspaceId ? workspace : null),
    listAll: async () => [workspace],
    listActive: async () => [workspace],
    subscribeToMutations: () => () => {},
  } satisfies Partial<WorkspaceRegistry>);
  const agent = createStub<ManagedAgent>({
    id: agentId,
    workspaceId,
    provider: "codex",
    pendingPermissions: new Map(),
  } satisfies Partial<ManagedAgent>);
  let onAttention: AgentAttentionCallback | undefined;
  const agents = createStub<AgentManager>({
    getAgent: (id) => (id === agentId ? agent : null),
    getLastAssistantMessage: async (...args) => {
      previews.push(args);
      return "**Editor** ready";
    },
    subscribe: () => () => {},
    onStop: () => () => {},
    setQueuedFollowUpHook: () => {},
    setAgentAttentionCallback: (callback) => {
      onAttention = callback;
    },
    getMetricsSnapshot: () => ({
      total: 1,
      subscriptionCount: 0,
      byLifecycle: { idle: 1 },
      withActiveForegroundTurn: 0,
      timelineStats: { totalItems: 0, maxItemsPerAgent: 0 },
    }),
  } satisfies Partial<AgentManager>);
  const terminalListeners = new Set<TerminalActivityListener>();
  const terminals = createStub<TerminalManager>({
    subscribeTerminalActivity(listener) {
      terminalListeners.add(listener);
      return () => {
        terminalListeners.delete(listener);
      };
    },
    subscribeTerminalWorkspaceContributionChanged: () => () => {},
    subscribeTerminalsChanged: () => () => {},
    listDirectories: () => [],
  } satisfies Partial<TerminalManager>);
  const diff = createStub<CheckoutDiffManager>({
    getMetrics: () => ({
      checkoutDiffTargetCount: 0,
      checkoutDiffSubscriptionCount: 0,
      checkoutDiffWatcherCount: 0,
      checkoutDiffFallbackRefreshTargetCount: 0,
    }),
    dispose: async () => {},
  } satisfies Partial<CheckoutDiffManager>);
  const config = createStub<DaemonConfigStore>({
    onApply: () => () => {},
    onChange: () => () => {},
  } satisfies Partial<DaemonConfigStore>);
  const providers = createStub<ProviderSnapshotManager>({
    supportsConfigRequiredProvider: () => false,
    destroy: () => {},
  } satisfies Partial<ProviderSnapshotManager>);
  const storage = createStub<AgentStorage>({
    get: async () => null,
    onRecordChange: () => () => {},
  } satisfies Partial<AgentStorage>);
  // The HTTP listener is never bound. An isolated home is supplied to the server; no
  // terminal, provider, push service or agent runtime is launched.
  const server = new VoiceAssistantWebSocketServer(
    createServer(),
    pino({ level: "silent" }),
    serverId,
    agents,
    storage,
    createStub<SessionOptions["downloadTokenStore"]>({}),
    paseoHome,
    config,
    null,
    { workspaceFileObserver, projectConfigStore },
    createStub<SessionOptions["workspaceAutoName"]>({}),
    createWorkspaceRuntimeStore(),
    undefined,
    undefined,
    terminals,
    undefined,
    "0.22.4-test",
    undefined,
    undefined,
    workspaces,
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
    undefined,
    undefined,
    undefined,
    undefined,
    createStub<SessionOptions["pushNotifications"]>({
      async send(...args) {
        pushes.push(args);
      },
    } satisfies Pick<SessionOptions["pushNotifications"], "send">),
  );
  let closing: Promise<void> | undefined;
  function close() {
    closing ??= server.close();
    return closing;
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
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(now));
  async function connect(clientId = "windows", projectless = true) {
    const peer = new Peer();
    await server.attachExternalSocket(peer, undefined, {
      principalId: "owner",
      permissions: OWNER_PERMISSIONS,
    });
    const hello: WSHelloMessage = {
      type: "hello",
      clientId,
      clientType: "browser",
      protocolVersion: 1,
      capabilities: {
        [CLIENT_CAPS.ownedSubscriptions]: true,
        [CLIENT_CAPS.projectlessWorkspaces]: projectless,
      },
    };
    peer.emit("message", JSON.stringify(hello));
    await setImmediate();
    expect(peer.messages.splice(0)).toMatchObject([
      { type: "status", payload: { status: "server_info", serverId, protocolVersion: 1 } },
    ]);
    return peer;
  }
  async function attention(overrides: Partial<AgentAttentionEvent> = {}) {
    if (!onAttention) throw new Error("Missing agent callback");
    onAttention({
      agentId,
      provider: "codex",
      reason: "finished",
      attentionTimestamp: new Date(now),
      ...overrides,
    });
    await setImmediate();
  }
  async function transition(activity: TerminalActivityTransitionEvent["activity"]) {
    for (const listener of terminalListeners)
      listener({
        terminalId,
        name: "Build",
        cwd,
        workspaceId,
        previous: { state: "working", changedAt: 10 },
        activity,
      });
    await setImmediate();
  }
  return {
    connect,
    server,
    agent,
    attention,
    previews,
    pushes,
    transition,
    terminalListeners,
    close,
  };
}

function finished(subscriptionId: string, shouldNotify: boolean, body = "Finished working.") {
  return {
    type: "agent_attention_required",
    payload: {
      subscriptionId,
      agentId,
      reason: "finished",
      timestamp: now,
      shouldNotify,
      notification: {
        title: "Agent finished",
        body,
        data: { serverId, agentId, workspaceId, reason: "finished" },
      },
    },
  };
}

test("a focused client without projectless workspace support cannot suppress the current client's notice", async () => {
  const { connect, attention, previews, pushes } = fixture();
  const current = await connect();
  const old = await connect("windows", false);
  const id = await current.observe(["agent_attention_required"]);
  await old.observe(["agent_attention_required"]);
  await current.focus(null, null, 1000);
  await old.focus(agentId, null);
  await attention({ finishedTurnId: "turn-editor" });
  expect(previews).toEqual([[agentId, "turn-editor"]]);
  expect(current.messages).toEqual([finished(id, true, "Editor ready")]);
  expect(old.messages).toEqual([]);
  expect(pushes).toEqual([]);
});

test("an unread finish delivered in-app remains silent across reconnect until the agent is evicted", async () => {
  const { connect, attention, pushes, server } = fixture();
  const peer = await connect();
  const id = await peer.observe(["agent_attention_required"]);
  await peer.focus(null, null);
  await attention();
  expect(peer.messages.splice(0)).toEqual([finished(id, true)]);
  peer.close();
  await setImmediate();
  await attention();
  expect(pushes).toEqual([]);
  const resumed = await connect();
  const next = await resumed.observe(["agent_attention_required"]);
  expect(next).not.toBe(id);
  await resumed.focus(null, null);
  await attention();
  server.evictAgentNotificationState(agentId);
  await attention();
  expect(resumed.messages).toEqual([finished(next, false), finished(next, true)]);
  expect(peer.messages).toEqual([]);
  expect(pushes).toEqual([]);
});

test("only one notifying owner on a socket rings; release hands the next unread finish to the other owner", async () => {
  const { connect, attention, pushes } = fixture();
  const peer = await connect();
  const passive = await peer.observe(["agent_attention_required"], false);
  const first = await peer.observe(["agent_attention_required"]);
  const second = await peer.observe(["agent_attention_required"]);
  await peer.focus(null, null);
  await attention();
  expect(peer.messages.splice(0)).toEqual([
    finished(passive, false),
    finished(first, true),
    finished(second, false),
  ]);
  await peer.release(first);
  await attention({ attentionTimestamp: new Date(Date.now() + 1) });
  expect(peer.messages).toEqual([finished(passive, false), finished(second, true)]);
  expect(pushes).toEqual([]);
});

test("a missing agent does not consume a finish and an error bypasses unread finish suppression", async () => {
  const { connect, attention, pushes, previews } = fixture();
  const passive = await connect();
  const id = await passive.observe(["agent_attention_required"], false);
  await passive.focus(agentId, null);
  await attention({ agentId: "removed", finishedTurnId: "discarded" });
  expect(previews).toEqual([]);
  expect(passive.messages).toEqual([]);
  expect(pushes).toEqual([]);
  await attention();
  await attention();
  await attention({ reason: "error" });
  const notification = {
    title: "Agent needs attention",
    body: "Encountered an error.",
    data: { serverId, workspaceId, agentId, reason: "error" },
  };
  expect(passive.messages).toEqual([
    finished(id, false),
    finished(id, false),
    {
      type: "agent_attention_required",
      payload: {
        subscriptionId: id,
        agentId,
        reason: "error",
        timestamp: now,
        shouldNotify: false,
        notification,
      },
    },
  ]);
  expect(pushes).toEqual([
    [finished(id, false).payload.notification, { kind: "agent", reason: "finished" }],
    [notification, { kind: "agent", reason: "error" }],
  ]);
});

function terminalEvent(
  subscriptionId: string,
  reason: "finished" | "needs_input",
  shouldNotify: boolean,
) {
  return {
    type: "terminal_attention_required",
    payload: {
      subscriptionId,
      serverId,
      terminalId,
      cwd,
      workspaceId,
      reason,
      title: reason === "finished" ? "Terminal finished" : "Terminal needs input",
      body: "Build",
      shouldNotify,
    },
  };
}

test("explicit terminal reasons override transition hints, and focus suppression ends on release", async () => {
  const { connect, transition, pushes } = fixture();
  const editor = await connect();
  const log = await connect();
  const editorId = await editor.observe(["terminal_attention_required"]);
  const logId = await log.observe(["terminal_attention_required"]);
  await editor.focus(null, terminalId, 2000);
  await log.focus(null, null);
  await transition({ state: "attention", attentionReason: "finished", changedAt: 20 });
  expect(editor.messages.splice(0)).toEqual([terminalEvent(editorId, "finished", false)]);
  expect(log.messages.splice(0)).toEqual([terminalEvent(logId, "finished", false)]);
  await editor.release(editorId);
  await transition({ state: "idle", attentionReason: "needs_input", changedAt: 30 });
  expect(editor.messages).toEqual([]);
  expect(log.messages).toEqual([terminalEvent(logId, "needs_input", true)]);
  expect(pushes).toEqual([]);
});

test("a passive terminal view cannot absorb a push once the last present owner disconnects", async () => {
  const { connect, transition, pushes, terminalListeners, close } = fixture();
  const mirror = await connect();
  const main = await connect("desktop");
  const mirrorId = await mirror.observe(["terminal_attention_required"], false);
  const mainId = await main.observe(["terminal_attention_required"]);
  await mirror.focus(null, terminalId);
  await main.focus(null, null, 180000);
  await transition({ state: "working", changedAt: 15 });
  await transition(null);
  expect(main.messages).toEqual([]);
  expect(mirror.messages).toEqual([]);
  await transition({ state: "idle", changedAt: 20 });
  expect(main.messages.splice(0)).toEqual([terminalEvent(mainId, "finished", true)]);
  expect(mirror.messages.splice(0)).toEqual([terminalEvent(mirrorId, "finished", false)]);
  expect(pushes).toEqual([]);
  main.close();
  await setImmediate();
  await transition({ state: "attention", changedAt: 40 });
  expect(main.messages).toEqual([]);
  expect(mirror.messages).toEqual([terminalEvent(mirrorId, "needs_input", false)]);
  expect(pushes).toEqual([
    [
      {
        title: "Terminal needs input",
        body: "Build",
        data: { serverId, terminalId, cwd, workspaceId },
      },
      { kind: "terminal", reason: "needs_input" },
    ],
  ]);
  expect(terminalListeners.size).toBe(1);
  await close();
  expect(terminalListeners.size).toBe(0);
});

test("terminal and agent streams on one shared session elect recipients independently", async () => {
  const { connect, transition, attention, pushes, server } = fixture();
  const agentWindow = await connect();
  const terminalWindow = await connect();
  const inactive = await connect("inactive");
  const a = await agentWindow.observe(["agent_attention_required"]);
  const t = await terminalWindow.observe(["terminal_attention_required"]);
  const both = await inactive.observe(["terminal_attention_required", "agent_attention_required"]);
  await inactive.focus(agentId, terminalId, 180001);
  await agentWindow.focus(null, terminalId, 100);
  await terminalWindow.focus(agentId, null);
  await Promise.all([attention(), transition({ state: "idle", changedAt: 100 })]);
  expect(server.listSessions()).toHaveLength(2);
  expect(agentWindow.messages).toEqual([finished(a, true)]);
  expect(terminalWindow.messages).toEqual([terminalEvent(t, "finished", true)]);
  expect(inactive.messages).toHaveLength(2);
  expect(inactive.messages).toContainEqual(finished(both, false));
  expect(inactive.messages).toContainEqual(terminalEvent(both, "finished", false));
  expect(pushes).toEqual([]);
});
