import type { ForgeService } from "../services/forge-service.js";
import type { Server as HTTPServer } from "node:http";
import pino from "pino";
import { FileObserver } from "./file-explorer/observer.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import type { ProjectConfigStore } from "../utils/paseo-config-file.js";
import { afterEach, expect, test, vi } from "vitest";
import type { AgentManager } from "./agent/agent-manager.js";
import { SessionDelivery } from "./session/owned-subscriptions/index.js";
import { asInternals, createStub } from "./test-utils/class-mocks.js";
import type { ProviderSnapshotManager } from "./agent/provider-snapshot-manager.js";
import type { WebSocketLike } from "./websocket-server.js";
import { VoiceAssistantWebSocketServer } from "./websocket-server.js";
import type { WorkspaceAutoName } from "./workspace-auto-name.js";
import type { ScheduleService } from "./schedule/service.js";
import type { CheckoutDiffManager } from "./checkout-diff-manager.js";
import type { DownloadTokenStore } from "./file-download/token-store.js";
import type { AgentStorage } from "./agent/agent-storage.js";
import type { DaemonConfigStore } from "./daemon-config-store.js";
import type { WorkspaceGitService } from "./workspace-git-service.js";

function createProviderSnapshotManagerForTest(): ProviderSnapshotManager {
  return createStub<ProviderSnapshotManager>({
    listRegisteredProviderIds: () => [],
    validateAgentConfiguration: async () => [],
    destroy: () => {},
  });
}

const servers: VoiceAssistantWebSocketServer[] = [];

afterEach(async () => {
  const pending = servers.splice(0);
  for (const server of pending) {
    for (const socket of asInternals<WebSocketServerInternals>(server).sessions.keys()) {
      socket.readyState = 3;
    }
  }
  await Promise.all(pending.map((server) => server.close()));
});

const wsModuleMock = vi.hoisted(() => {
  class MockWebSocketServer {
    on(_event: string, _handler: (...args: unknown[]) => void): this {
      return this;
    }

    close(): void {}
  }

  return { MockWebSocketServer };
});

vi.mock("ws", () => ({ WebSocketServer: wsModuleMock.MockWebSocketServer }));

interface WebSocketServerInternals {
  sessions: Map<WebSocketLike, SessionConnectionFixture>;
  handleRawMessage(ws: WebSocketLike, data: string): void;
  cleanupConnection(connection: SessionConnectionFixture, logMessage: string): Promise<void>;
}

interface SessionConnectionFixture {
  lifecycle: "reconnectable";
  session: SessionFixture;
  principalId: string;
  sessionKey: string;
  clientId: string;
  appVersion: string | null;
  clientCapabilities: Record<string, unknown> | null;
  connectionLogger: pino.Logger;
  sockets: Set<WebSocketLike>;
  externalDisconnectCleanupTimeout: ReturnType<typeof setTimeout> | null;
}

interface SessionFixture {
  delivery: SessionDelivery;
  handleMessage: ReturnType<typeof vi.fn>;
  publish: ReturnType<typeof vi.fn>;
  cleanup: ReturnType<typeof vi.fn>;
  getRuntimeMetrics: ReturnType<typeof vi.fn>;
  getPermissions: ReturnType<typeof vi.fn>;
  isRouted: ReturnType<typeof vi.fn>;
}

function createLogger(): pino.Logger {
  return pino({ level: "silent" });
}

function createSocket(): WebSocketLike {
  return {
    readyState: 1,
    bufferedAmount: 0,
    send: vi.fn(),
    close: vi.fn(),
    on: vi.fn(),
    once: vi.fn(),
  };
}

function createSessionFixture(): SessionFixture {
  return {
    delivery: new SessionDelivery(() => {}),
    handleMessage: vi.fn(async () => {}),
    publish: vi.fn(),
    cleanup: vi.fn(async () => {}),
    getRuntimeMetrics: vi.fn(() => ({ inflightRequests: 0 })),
    getPermissions: vi.fn(() => []),
    isRouted: vi.fn(() => false),
  };
}

function createServer(): VoiceAssistantWebSocketServer {
  const logger = createLogger();
  const agentManager = createStub<AgentManager>({
    subscribe: () => () => {},
    onStop: () => () => {},
    hasInFlightRun: () => false,
    canSteer: () => false,
    hasPendingPermissions: () => false,
    releasePendingTurnClaim: () => {},
    setQueuedFollowUpHook: () => {},
    tryRunOutOfBand: async () => false,
    setAgentAttentionCallback: () => {},
    listAgents: () => [],
    listProviderSubagentActivity: () => [],
    getMetricsSnapshot: () => ({
      total: 0,
      byLifecycle: {},
      withActiveForegroundTurn: 0,
      timelineStats: { totalItems: 0, maxItemsPerAgent: 0 },
    }),
    updateProviderRegistry: () => {},
  });
  const checkoutDiffManager = createStub<CheckoutDiffManager>({
    scheduleRefreshForCwd: () => {},
    getMetrics: () => ({
      checkoutDiffTargetCount: 0,
      checkoutDiffSubscriptionCount: 0,
      checkoutDiffWatcherCount: 0,
      checkoutDiffFallbackRefreshTargetCount: 0,
    }),
    dispose: () => {},
  });
  const workspaceGitService = createStub<WorkspaceGitService>({
    dispose: async () => {},
    getMetrics: () => ({
      workspaceTargetCount: 0,
      workspaceListenerCount: 0,
      repositoryTargetCount: 0,
      repositoryWorkspaceLinkCount: 0,
      workingTreeWatchTargetCount: 0,
      workingTreeWatchListenerCount: 0,
      workspaceObservationSetupInFlightCount: 0,
      workingTreeWatchSetupInFlightCount: 0,
      workspaceRefreshInFlightCount: 0,
      workspaceRefreshQueuedCount: 0,
      workspaceRefreshAdmissionActiveCount: 0,
      workspaceRefreshAdmissionPendingCount: 0,
      workspaceObservationSetupAdmissionActiveCount: 0,
      workspaceObservationSetupAdmissionPendingCount: 0,
      fetchInFlightCount: 0,
      snapshotUpdatedListenerCount: 0,
      watcherErrorCallbackCount: 0,
      fileObserver: {
        activeObservationCount: 0,
        nativeHandleCount: 0,
        nativeTrackedFileCount: 0,
        pendingEventCount: 0,
        pendingReconciliationWorkCount: 0,
        pendingClassificationCount: 0,
        reconciliationInFlightCount: 0,
        reconciliationCount: 0,
        scopedReconciliationCount: 0,
        fullReconciliationCount: 0,
        reconciliationFailureCount: 0,
        observerFailureCount: 0,
        directoryLimitFailureCount: 0,
        nativeEventCount: 0,
        nativeChangeEventCount: 0,
        nativeRenameEventCount: 0,
        nativePathlessEventCount: 0,
        nativeClassificationCount: 0,
        nativeShallowScanCount: 0,
        lastReconciliationDurationMs: 0,
        maxReconciliationDurationMs: 0,
      },
    }),
  });
  const server = new VoiceAssistantWebSocketServer(
    createStub<HTTPServer>({}),
    logger,
    "server-session-flows",
    agentManager,
    createStub<AgentStorage>({ onRecordChange: () => () => {} }),
    createStub<DownloadTokenStore>({}),
    "/tmp/paseo-websocket-session-flows",
    createStub<DaemonConfigStore>({
      onApply: () => () => {},
      onChange: () => () => {},
      get: () => ({ mcp: { injectIntoAgents: false }, providers: {} }),
    }),
    null,
    {
      allowedOrigins: new Set(),
      workspaceFileObserver: new FileObserver(),
      projectConfigStore: createStub<ProjectConfigStore>({}),
    },
    createStub<WorkspaceAutoName>({
      scheduleForDirectory: () => {},
      scheduleForWorktree: () => {},
    }),
    createWorkspaceRuntimeStore(),
    undefined,
    undefined,
    undefined,
    undefined,
    "2026.12.28-test",
    undefined,
    undefined,
    undefined,
    createStub<ScheduleService>({}),
    checkoutDiffManager,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    workspaceGitService,
    createStub<ForgeService>({}),
    undefined,
    createProviderSnapshotManagerForTest(),
  );
  servers.push(server);
  return server;
}

test("broadcast publishes one session message per logical session", () => {
  const server = createServer();
  const first = createSessionFixture();
  const second = createSessionFixture();
  const firstSocket = createSocket();
  const secondSocket = createSocket();
  first.delivery.attach(firstSocket, true);
  second.delivery.attach(secondSocket, true);
  const internals = asInternals<WebSocketServerInternals>(server);
  const firstConnection = connection(first, firstSocket, "client-1");
  const secondConnection = connection(second, secondSocket, "client-2");
  internals.sessions.set(firstSocket, firstConnection);
  internals.sessions.set(secondSocket, secondConnection);

  server.broadcast({
    type: "session",
    message: { type: "status", payload: { status: "server_info" } },
  });

  expect(first.publish).toHaveBeenCalledExactlyOnceWith({
    type: "status",
    payload: { status: "server_info" },
  });
  expect(second.publish).toHaveBeenCalledExactlyOnceWith({
    type: "status",
    payload: { status: "server_info" },
  });
});

test("broadcast sends non-session frames directly to every connected socket", () => {
  const server = createServer();
  const first = createSessionFixture();
  const second = createSessionFixture();
  const firstSocket = createSocket();
  const secondSocket = createSocket();
  first.delivery.attach(firstSocket, true);
  second.delivery.attach(secondSocket, true);
  const internals = asInternals<WebSocketServerInternals>(server);
  internals.sessions.set(firstSocket, connection(first, firstSocket, "client-1"));
  internals.sessions.set(secondSocket, connection(second, secondSocket, "client-2"));

  server.broadcast({ type: "pong" });

  expect(firstSocket.send).toHaveBeenCalledExactlyOnceWith('{"type":"pong"}');
  expect(secondSocket.send).toHaveBeenCalledExactlyOnceWith('{"type":"pong"}');
});

test("active raw ping is answered by the transport without entering the session", () => {
  const server = createServer();
  const session = createSessionFixture();
  const socket = createSocket();
  session.delivery.attach(socket, true);
  const internals = asInternals<WebSocketServerInternals>(server);
  internals.sessions.set(socket, connection(session, socket, "client-1"));

  internals.handleRawMessage(socket, JSON.stringify({ type: "ping" }));

  expect(socket.send).toHaveBeenCalledExactlyOnceWith('{"type":"pong"}');
  expect(session.handleMessage).not.toHaveBeenCalled();
});

test("raw session messages are dispatched with their physical source", async () => {
  const server = createServer();
  const session = createSessionFixture();
  const socket = createSocket();
  session.delivery.attach(socket, true);
  const internals = asInternals<WebSocketServerInternals>(server);
  internals.sessions.set(socket, connection(session, socket, "client-1"));

  let resolveDispatch: () => void = () => {};
  const dispatchComplete = new Promise<void>((resolve) => {
    resolveDispatch = resolve;
  });
  session.handleMessage.mockImplementationOnce(async () => {
    resolveDispatch();
  });

  internals.handleRawMessage(
    socket,
    JSON.stringify({
      type: "session",
      message: { type: "ping", requestId: "request-1", clientSentAt: 7 },
    }),
  );
  await dispatchComplete;

  expect(session.handleMessage).toHaveBeenCalledExactlyOnceWith(
    { type: "ping", requestId: "request-1", clientSentAt: 7 },
    socket,
  );
});

test("cleanupConnection removes every socket and tears down the logical session", async () => {
  const server = createServer();
  const session = createSessionFixture();
  const firstSocket = createSocket();
  const secondSocket = createSocket();
  firstSocket.readyState = 3;
  secondSocket.readyState = 3;
  session.delivery.attach(firstSocket, true);
  session.delivery.attach(secondSocket, true);
  const internals = asInternals<WebSocketServerInternals>(server);
  const logical = connection(session, firstSocket, "client-1");
  logical.sockets.add(secondSocket);
  internals.sessions.set(firstSocket, logical);
  internals.sessions.set(secondSocket, logical);

  await internals.cleanupConnection(logical, "test teardown");

  expect(internals.sessions).toEqual(new Map());
  expect(logical.sockets).toEqual(new Set());
  expect(session.cleanup).toHaveBeenCalledExactlyOnceWith();
});

function connection(
  session: SessionFixture,
  socket: WebSocketLike,
  clientId: string,
): SessionConnectionFixture {
  return {
    lifecycle: "reconnectable",
    session,
    principalId: "owner",
    sessionKey: `session-key-${clientId}`,
    clientId,
    appVersion: "1.0.0",
    clientCapabilities: null,
    connectionLogger: createLogger(),
    sockets: new Set([socket]),
    externalDisconnectCleanupTimeout: null,
  };
}
