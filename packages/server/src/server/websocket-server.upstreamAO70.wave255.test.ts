import { EventEmitter } from "node:events";
import type { Server as HTTPServer } from "node:http";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentManager } from "./agent/agent-manager.js";
import { CLIENT_CAPS } from "@getpaseo/protocol/client-capabilities";
import type { AgentStorage } from "./agent/agent-storage.js";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import type { CheckoutDiffManager } from "./checkout-diff-manager.js";
import type { DaemonConfigStore } from "./daemon-config-store.js";
import { FileObserver } from "./file-explorer/observer.js";
import type { ForgeService } from "../services/forge-service.js";
import type { DownloadTokenStore } from "./file-download/token-store.js";
import type { ProviderSnapshotManager } from "./agent/provider-snapshot-manager.js";
import type { ProjectConfigStore } from "../utils/paseo-config-file.js";
import type { ScheduleService } from "./schedule/service.js";
import { createStub, asInternals } from "./test-utils/class-mocks.js";
import type { WorkspaceAutoName } from "./workspace-auto-name.js";
import type { WorkspaceGitService } from "./workspace-git-service.js";
import { VoiceAssistantWebSocketServer, type WebSocketLike } from "./websocket-server.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import type { SessionOutboundMessage, WSHelloMessage } from "./messages.js";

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

class MemorySocket extends EventEmitter implements WebSocketLike {
  readyState = 1;
  bufferedAmount = 0;
  readonly messages: SessionOutboundMessage[] = [];
  readonly closes: Array<{ code: number; reason: string }> = [];

  send(data: string | Uint8Array | ArrayBuffer, callback?: (error?: Error) => void): void {
    if (typeof data !== "string") throw new Error("Expected text session frame");
    const envelope = JSON.parse(data) as { type: string; message: SessionOutboundMessage };
    if (envelope.type !== "session") throw new Error(`Unexpected envelope: ${envelope.type}`);
    this.messages.push(envelope.message);
    callback?.();
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.closes.push({ code, reason });
    this.emit("close", code, reason);
  }
}

interface SessionFixture {
  cleanup: ReturnType<typeof vi.fn>;
  isRouted: ReturnType<typeof vi.fn>;
  clearAgentTimelineSubscription: ReturnType<typeof vi.fn>;
}

interface ConnectionFixture {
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

interface ServerInternals {
  pendingConnections: Map<WebSocketLike, unknown>;
  sessions: Map<WebSocketLike, ConnectionFixture>;
  externalSessionsByKey: Map<string, ConnectionFixture>;
  detachSocket(ws: WebSocketLike, details: { code?: number; reason?: unknown }): Promise<void>;
}

function createProviderSnapshotManager(): ProviderSnapshotManager {
  return createStub<ProviderSnapshotManager>({
    listRegisteredProviderIds: () => [],
    supportsConfigRequiredProvider: () => false,
    validateAgentConfiguration: async () => [],
    destroy: () => {},
  });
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
  return new VoiceAssistantWebSocketServer(
    createStub<HTTPServer>({}),
    pino({ level: "silent" }),
    "wave223-server",
    agentManager,
    createStub<AgentStorage>({ onRecordChange: () => () => {} }),
    createStub<DownloadTokenStore>({}),
    "/tmp/wave223-home",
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
    "wave223",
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
    createProviderSnapshotManager(),
  );
}

function hello(clientId: string): WSHelloMessage {
  return {
    type: "hello",
    clientId,
    clientType: "browser",
    protocolVersion: 1,
    capabilities: { [CLIENT_CAPS.ownedSubscriptions]: true },
  };
}

async function attachAndHello(
  server: VoiceAssistantWebSocketServer,
  socket: MemorySocket,
  metadata: { transport: "relay"; externalSessionKey: string },
  principalId: string,
  clientId: string,
): Promise<void> {
  await server.attachExternalSocket(socket, metadata, {
    principalId,
    permissions: OWNER_PERMISSIONS,
  });
  socket.emit("message", JSON.stringify(hello(clientId)));
  await new Promise<void>((resolve) => setImmediate(resolve));
  const internals = asInternals<ServerInternals>(server);
  if (!internals.sessions.has(socket)) {
    throw new Error(
      `Attach failed closes=${JSON.stringify(socket.closes)} messages=${JSON.stringify(socket.messages)}`,
    );
  }
}

afterEach(() => vi.useRealTimers());

describe("WebSocketServer Wave255 active admission and cleanup", () => {
  it("publishes workspace and project updates once, isolates a session error, and recovers", async () => {
    const server = createServer();
    const socket = new MemorySocket();
    await attachAndHello(
      server,
      socket,
      { transport: "relay", externalSessionKey: "publish-session" },
      "principal-publish",
      "browser-publish",
    );
    const session = server.listSessions()[0];
    if (!session) throw new Error("Expected an admitted logical session");
    const workspaceUpdates = vi
      .spyOn(session, "emitWorkspaceUpdatesForExternalWorkspaceIds")
      .mockResolvedValue();
    const projectUpdates = vi
      .spyOn(session, "emitProjectUpdate")
      .mockRejectedValue(new Error("synthetic publish failure"));

    await server.publishWorkspaceUpdates(["workspace-synthetic"]);
    server.publishProjectUpdate({ kind: "remove", projectId: "project-synthetic" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(workspaceUpdates).toHaveBeenCalledTimes(1);
    expect(workspaceUpdates).toHaveBeenCalledWith(["workspace-synthetic"]);
    expect(projectUpdates).toHaveBeenCalledTimes(1);

    projectUpdates.mockResolvedValue(undefined);
    server.publishProjectUpdate({ kind: "remove", projectId: "project-synthetic" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(projectUpdates).toHaveBeenCalledTimes(2);
    expect(server.listSessions()).toHaveLength(1);
    await server.close();
  });

  it("admits a second socket into the active reconnectable session", async () => {
    const server = createServer();
    const first = new MemorySocket();
    const second = new MemorySocket();
    const metadata = { transport: "relay" as const, externalSessionKey: "duplicate-session" };
    await attachAndHello(server, first, metadata, "principal-one", "browser-one");
    await server.attachExternalSocket(second, metadata, {
      principalId: "principal-two",
      permissions: OWNER_PERMISSIONS,
    });
    second.emit("message", JSON.stringify(hello("browser-two")));
    await new Promise<void>((resolve) => setImmediate(resolve));
    const internals = asInternals<ServerInternals>(server);
    expect(internals.sessions.has(first)).toBe(true);
    expect(internals.sessions.has(second)).toBe(true);
    expect(internals.externalSessionsByKey.size).toBe(2);
    expect(second.closes).toEqual([]);
    await server.close();
  });

  it("publishes once per logical session across multiple sockets and cleans one socket", async () => {
    const server = createServer();
    const first = new MemorySocket();
    const second = new MemorySocket();
    const metadata = { transport: "relay" as const, externalSessionKey: "multi-socket-session" };
    await attachAndHello(server, first, metadata, "principal-shared", "browser-shared");
    await attachAndHello(server, second, metadata, "principal-shared", "browser-shared");
    const sessions = server.listSessions();
    expect(sessions).toHaveLength(1);
    const session = sessions[0];
    if (!session) throw new Error("Expected a shared logical session");
    const workspaceUpdates = vi
      .spyOn(session, "emitWorkspaceUpdatesForExternalWorkspaceIds")
      .mockResolvedValue();
    const projectUpdates = vi.spyOn(session, "emitProjectUpdate").mockResolvedValue();

    await server.publishWorkspaceUpdates(["workspace-shared"]);
    server.publishProjectUpdate({ kind: "remove", projectId: "project-shared" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(workspaceUpdates).toHaveBeenCalledTimes(1);
    expect(projectUpdates).toHaveBeenCalledTimes(1);

    first.close(1000, "one socket closed");
    await new Promise<void>((resolve) => setImmediate(resolve));
    const internals = asInternals<ServerInternals>(server);
    expect(internals.sessions.has(first)).toBe(false);
    expect(internals.sessions.has(second)).toBe(true);
    expect(server.listSessions()).toHaveLength(1);
    await server.close();
  });

  it("cleans a pending admission after a transport error before hello", async () => {
    const server = createServer();
    const socket = new MemorySocket();
    const internals = asInternals<ServerInternals>(server);
    await server.attachExternalSocket(socket, {
      transport: "relay",
      externalSessionKey: "pending-error-session",
    });
    expect(internals.pendingConnections.size).toBe(1);
    socket.emit("error", new Error("synthetic pending transport error"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(internals.pendingConnections.size).toBe(0);
    expect(internals.sessions.size).toBe(0);
    await server.close();
  });
});
