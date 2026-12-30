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
import type { SessionOutboundMessage } from "./messages.js";

function createProviderSnapshotManagerForTest(): ProviderSnapshotManager {
  return createStub<ProviderSnapshotManager>({
    listRegisteredProviderIds: () => [],
    validateAgentConfiguration: async () => [],
    destroy: () => {},
  });
}

const servers: VoiceAssistantWebSocketServer[] = [];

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

afterEach(async () => {
  const pending = servers.splice(0);
  for (const server of pending) {
    for (const socket of asInternals<WebSocketServerInternals>(server).sessions.keys()) {
      socket.readyState = 3;
    }
  }
  await Promise.all(pending.map((server) => server.close()));
});

interface WebSocketServerInternals {
  sessions: Map<WebSocketLike, SessionConnectionFixture>;
  handleRawMessage(ws: WebSocketLike, data: string): void;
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
  cleanup: ReturnType<typeof vi.fn>;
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

function createSessionFixture() {
  const delivered: SessionOutboundMessage[] = [];
  const session: SessionFixture = {
    delivery: new SessionDelivery((_source, message) => {
      delivered.push(message);
    }),
    handleMessage: vi.fn(async () => {}),
    cleanup: vi.fn(async () => {}),
  };
  return { session, delivered };
}

function createServer(): VoiceAssistantWebSocketServer {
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
    createLogger(),
    "websocket-rpc-coverage",
    agentManager,
    createStub<AgentStorage>({ onRecordChange: () => () => {} }),
    createStub<DownloadTokenStore>({}),
    "/tmp/paseo-websocket-rpc-coverage",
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

function attachActiveSession(
  server: VoiceAssistantWebSocketServer,
  session: SessionFixture,
  socket: WebSocketLike,
): void {
  session.delivery.attach(socket, false);
  asInternals<WebSocketServerInternals>(server).sessions.set(socket, {
    lifecycle: "reconnectable",
    session,
    principalId: "owner",
    sessionKey: "websocket-rpc-coverage-session",
    clientId: "websocket-rpc-coverage-client",
    appVersion: "1.0.0",
    clientCapabilities: null,
    connectionLogger: createLogger(),
    sockets: new Set([socket]),
    externalDisconnectCleanupTimeout: null,
  });
}

test("returns a status error through SessionDelivery for malformed JSON", () => {
  const server = createServer();
  const fixture = createSessionFixture();
  const socket = createSocket();
  attachActiveSession(server, fixture.session, socket);

  asInternals<WebSocketServerInternals>(server).handleRawMessage(socket, "{");

  expect(fixture.session.handleMessage).not.toHaveBeenCalled();
  expect(fixture.delivered).toEqual([
    {
      type: "status",
      payload: { status: "error", message: expect.stringContaining("Invalid message:") },
    },
  ]);
});

test("returns an unknown_schema rpc error for an unrecognized session request", () => {
  const server = createServer();
  const fixture = createSessionFixture();
  const socket = createSocket();
  attachActiveSession(server, fixture.session, socket);

  asInternals<WebSocketServerInternals>(server).handleRawMessage(
    socket,
    JSON.stringify({
      type: "session",
      message: { type: "session.future.request", requestId: "future-1" },
    }),
  );

  expect(fixture.session.handleMessage).not.toHaveBeenCalled();
  expect(fixture.delivered).toEqual([
    {
      type: "rpc_error",
      payload: {
        requestId: "future-1",
        requestType: "session.future.request",
        error: expect.stringContaining("Unknown request, try upgrading the daemon"),
        code: "unknown_schema",
      },
    },
  ]);
});

test("turns a rejected session dispatch into a correlated invalid_message failure", async () => {
  const server = createServer();
  const fixture = createSessionFixture();
  const socket = createSocket();
  attachActiveSession(server, fixture.session, socket);
  fixture.session.handleMessage.mockRejectedValueOnce(new Error("dispatch failed"));

  asInternals<WebSocketServerInternals>(server).handleRawMessage(
    socket,
    JSON.stringify({
      type: "session",
      message: { type: "ping", requestId: "dispatch-fail", clientSentAt: 9 },
    }),
  );
  await Promise.resolve();
  await Promise.resolve();

  expect(fixture.session.handleMessage).toHaveBeenCalledExactlyOnceWith(
    { type: "ping", requestId: "dispatch-fail", clientSentAt: 9 },
    socket,
  );
  expect(fixture.delivered).toEqual([
    {
      type: "rpc_error",
      payload: {
        requestId: "dispatch-fail",
        requestType: "ping",
        error: "Invalid message: dispatch failed",
        code: "invalid_message",
      },
    },
  ]);
});
