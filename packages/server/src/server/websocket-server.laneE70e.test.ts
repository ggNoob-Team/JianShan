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
  externalSessionsByKey: Map<string, SessionConnectionFixture>;
  detachSocket(
    ws: WebSocketLike,
    details: { code?: number; reason?: unknown; error?: Error },
  ): Promise<void>;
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
  cleanup: ReturnType<typeof vi.fn>;
  clearAgentTimelineSubscription: ReturnType<typeof vi.fn>;
  isRouted: ReturnType<typeof vi.fn>;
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
    pino({ level: "silent" }),
    "lane-e70e-websocket",
    agentManager,
    createStub<AgentStorage>({ onRecordChange: () => () => {} }),
    createStub<DownloadTokenStore>({}),
    "/tmp/paseo-lane-e70e-websocket",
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
    "2026.12.28-lane-e70e",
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

function attachConnection(server: VoiceAssistantWebSocketServer, routed = false) {
  const socket = createSocket();
  const session: SessionFixture = {
    delivery: new SessionDelivery(() => {}),
    cleanup: vi.fn(async () => {}),
    clearAgentTimelineSubscription: vi.fn(),
    isRouted: vi.fn(() => routed),
  };
  session.delivery.attach(socket, false);
  const connection: SessionConnectionFixture = {
    lifecycle: "reconnectable",
    session,
    principalId: "owner",
    sessionKey: routed ? "routed-session" : "reconnectable-session",
    clientId: routed ? "routed-client" : "reconnectable-client",
    appVersion: "1.0.0",
    clientCapabilities: null,
    connectionLogger: pino({ level: "silent" }),
    sockets: new Set([socket]),
    externalDisconnectCleanupTimeout: null,
  };
  const internals = asInternals<WebSocketServerInternals>(server);
  internals.sessions.set(socket, connection);
  internals.externalSessionsByKey.set(connection.sessionKey, connection);
  return { connection, internals, session, socket };
}

test("keeps a reconnectable session alive after its last socket disconnects, then cleans it explicitly", async () => {
  const server = createServer();
  const fixture = attachConnection(server);

  await fixture.internals.detachSocket(fixture.socket, { code: 1006, reason: "network lost" });

  expect(fixture.internals.sessions).toEqual(new Map());
  expect(fixture.connection.sockets).toEqual(new Set());
  expect(fixture.session.clearAgentTimelineSubscription).toHaveBeenCalledExactlyOnceWith(
    fixture.socket,
  );
  expect(fixture.session.cleanup).not.toHaveBeenCalled();
  expect(fixture.connection.externalDisconnectCleanupTimeout).not.toBeNull();
  expect(fixture.internals.externalSessionsByKey.get(fixture.connection.sessionKey)).toBe(
    fixture.connection,
  );

  await fixture.internals.cleanupConnection(fixture.connection, "lane E explicit cleanup");

  expect(fixture.session.cleanup).toHaveBeenCalledExactlyOnceWith();
  expect(fixture.connection.externalDisconnectCleanupTimeout).toBeNull();
  expect(fixture.internals.externalSessionsByKey).toEqual(new Map());
});

test("cleans a routed session immediately instead of arming reconnect grace", async () => {
  const server = createServer();
  const fixture = attachConnection(server, true);

  await fixture.internals.detachSocket(fixture.socket, { code: 1000, reason: "route closed" });

  expect(fixture.session.clearAgentTimelineSubscription).toHaveBeenCalledExactlyOnceWith(
    fixture.socket,
  );
  expect(fixture.session.cleanup).toHaveBeenCalledExactlyOnceWith();
  expect(fixture.connection.externalDisconnectCleanupTimeout).toBeNull();
  expect(fixture.internals.externalSessionsByKey).toEqual(new Map());
});
