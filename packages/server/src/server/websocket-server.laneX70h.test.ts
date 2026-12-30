import type { ForgeService } from "../services/forge-service.js";
import type { Server as HTTPServer } from "node:http";
import pino from "pino";
import { FileObserver } from "./file-explorer/observer.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import type { ProjectConfigStore } from "../utils/paseo-config-file.js";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { AgentManager } from "./agent/agent-manager.js";
import { SessionDelivery } from "./session/owned-subscriptions/index.js";
import { asInternals, createStub } from "./test-utils/class-mocks.js";
import type { ProviderSnapshotManager } from "./agent/provider-snapshot-manager.js";
import type { AgentStorage } from "./agent/agent-storage.js";
import type { DaemonConfigStore } from "./daemon-config-store.js";
import type { DownloadTokenStore } from "./file-download/token-store.js";
import type { ScheduleService } from "./schedule/service.js";
import type { CheckoutDiffManager } from "./checkout-diff-manager.js";
import type { WorkspaceAutoName } from "./workspace-auto-name.js";
import type { WorkspaceGitService } from "./workspace-git-service.js";
import type { WebSocketLike, VoiceAssistantWebSocketServer } from "./websocket-server.js";
import { VoiceAssistantWebSocketServer as WebSocketServer } from "./websocket-server.js";

function createProviderSnapshotManagerForTest(): ProviderSnapshotManager {
  return createStub<ProviderSnapshotManager>({
    listRegisteredProviderIds: () => [],
    validateAgentConfiguration: async () => [],
    destroy: () => {},
  });
}

const servers: VoiceAssistantWebSocketServer[] = [];

const wsModuleMock = vi.hoisted(() => {
  class MemoryWebSocketServer {
    on(_event: string, _listener: (...args: unknown[]) => void): this {
      return this;
    }
    close(): void {}
  }
  return { MemoryWebSocketServer };
});

vi.mock("ws", () => ({ WebSocketServer: wsModuleMock.MemoryWebSocketServer }));

interface SessionFixture {
  delivery: SessionDelivery;
  cleanup: ReturnType<typeof vi.fn>;
  clearAgentTimelineSubscription: ReturnType<typeof vi.fn>;
  getPermissions: ReturnType<typeof vi.fn>;
  isRouted: ReturnType<typeof vi.fn>;
  handleMessage: ReturnType<typeof vi.fn>;
  getRuntimeMetrics: ReturnType<typeof vi.fn>;
  resetPeakInflight: ReturnType<typeof vi.fn>;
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

interface WebSocketInternals {
  sessions: Map<WebSocketLike, SessionConnectionFixture>;
  externalSessionsByKey: Map<string, SessionConnectionFixture>;
  handleRawMessage(ws: WebSocketLike, data: string): void;
  detachSocket(ws: WebSocketLike, details: { code?: number; reason?: unknown }): Promise<void>;
}

function createSocket() {
  const sent: string[] = [];
  const terminate = vi.fn();
  const socket = {
    readyState: 1,
    bufferedAmount: 0,
    send: vi.fn((data: string | Uint8Array | ArrayBuffer) => {
      if (typeof data === "string") sent.push(data);
    }),
    close: vi.fn(),
    terminate,
    on: vi.fn(),
    once: vi.fn(),
  } satisfies WebSocketLike;
  return Object.assign(socket, { sent });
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
  const server = new WebSocketServer(
    createStub<HTTPServer>({}),
    pino({ level: "silent" }),
    "server-lanex70h",
    agentManager,
    createStub<AgentStorage>({ onRecordChange: () => () => {} }),
    createStub<DownloadTokenStore>({}),
    "/tmp/paseo-lanex70h-websocket",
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
    "2026.12.28-lanex70h",
    undefined,
    undefined,
    undefined,
    createStub<ScheduleService>({}),
    createStub<CheckoutDiffManager>({
      dispose: () => {},
      getMetrics: () => ({
        checkoutDiffTargetCount: 0,
        checkoutDiffSubscriptionCount: 0,
        checkoutDiffWatcherCount: 0,
        checkoutDiffFallbackRefreshTargetCount: 0,
      }),
    }),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    createStub<WorkspaceGitService>({
      dispose: async () => {},
      getMetrics: () => ({
        workspaceTargetCount: 0,
        workspaceListenerCount: 0,
        repositoryTargetCount: 0,
        repositoryWorkspaceLinkCount: 0,
        workingTreeWatchTargetCount: 0,
        workingTreeWatchListenerCount: 0,
        workspaceRefreshInFlightCount: 0,
        workspaceRefreshQueuedCount: 0,
        workspaceRefreshAdmissionActiveCount: 0,
        workspaceRefreshAdmissionPendingCount: 0,
        workspaceObservationSetupInFlightCount: 0,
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
    }),
    createStub<ForgeService>({}),
    undefined,
    createProviderSnapshotManagerForTest(),
  );
  servers.push(server);
  return server;
}

function attachSession(server: VoiceAssistantWebSocketServer) {
  const socket = createSocket();
  const session: SessionFixture = {
    delivery: new SessionDelivery(() => {}),
    cleanup: vi.fn(async () => {}),
    clearAgentTimelineSubscription: vi.fn(),
    getPermissions: vi.fn(() => ["daemon.read"]),
    isRouted: vi.fn(() => false),
    handleMessage: vi.fn(async () => {}),
    getRuntimeMetrics: vi.fn(() => ({
      terminalDirectorySubscriptionCount: 0,
      terminalSubscriptionCount: 0,
      workspaceGitWatchedDirectoryCount: 0,
      workspaceGitWorkspaceRecordCount: 0,
      workspaceGitSubscriptionCount: 0,
      inflightRequests: 0,
      peakInflightRequests: 0,
    })),
    resetPeakInflight: vi.fn(),
  };
  session.delivery.attach(socket, true);
  const connection: SessionConnectionFixture = {
    lifecycle: "reconnectable",
    session,
    principalId: "principal-lanex70h",
    sessionKey: "session-lanex70h",
    clientId: "client-lanex70h",
    appVersion: "test",
    clientCapabilities: null,
    connectionLogger: pino({ level: "silent" }),
    sockets: new Set([socket]),
    externalDisconnectCleanupTimeout: null,
  };
  const internals = asInternals<WebSocketInternals>(server);
  internals.sessions.set(socket, connection);
  internals.externalSessionsByKey.set(connection.sessionKey, connection);
  return { socket, session, connection, internals };
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    const internals = asInternals<WebSocketInternals>(server);
    for (const socket of internals.sessions.keys()) socket.readyState = 3;
    await server.close();
  }
  vi.useRealTimers();
});

describe("websocket server in-memory transport lifecycle", () => {
  test("routes session messages and answers a lease-renewing ping on the same socket", async () => {
    const server = createServer();
    const fixture = attachSession(server);
    const { internals, socket, session } = fixture;

    internals.handleRawMessage(
      socket,
      JSON.stringify({ type: "session", message: { type: "ping", requestId: "ping-1" } }),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(session.handleMessage).toHaveBeenCalledExactlyOnceWith(
      { type: "ping", requestId: "ping-1" },
      socket,
    );

    internals.handleRawMessage(socket, JSON.stringify({ type: "ping" }));
    expect(socket.sent.map((frame) => JSON.parse(frame))).toEqual([{ type: "pong" }]);
  });

  test("waits through reconnect grace, then cleans the session and closes an expired lease", async () => {
    vi.useFakeTimers();
    const server = createServer();
    const fixture = attachSession(server);
    const { internals, socket, session, connection } = fixture;

    internals.handleRawMessage(socket, JSON.stringify({ type: "ping" }));
    await internals.detachSocket(socket, { code: 1006, reason: "offline" });
    expect(session.cleanup).not.toHaveBeenCalled();
    expect(internals.externalSessionsByKey.has(connection.sessionKey)).toBe(true);

    await vi.advanceTimersByTimeAsync(89_999);
    expect(session.cleanup).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(session.cleanup).toHaveBeenCalledExactlyOnceWith();
    expect(internals.externalSessionsByKey.has(connection.sessionKey)).toBe(false);

    const second = attachSession(server).socket;
    internals.handleRawMessage(second, JSON.stringify({ type: "ping" }));
    await vi.advanceTimersByTimeAsync(50_000);
    expect(second.terminate).toHaveBeenCalledExactlyOnceWith();
  });
});
