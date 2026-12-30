import pino from "pino";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { DaemonRuntimeConfig } from "./daemon-session.js";
import {
  collectDaemonDiagnostics,
  redactDiagnostic,
  type DaemonDiagnosticsOptions,
  type DaemonWebSocketRuntimeDiagnosticSnapshot,
} from "./diagnostics.js";
import {
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
} from "../../workspace-registry.js";

const mocks = vi.hoisted(() => ({
  statfs: vi.fn(),
  open: vi.fn(),
  cpus: vi.fn(),
  freemem: vi.fn(),
  loadavg: vi.fn(),
  platform: vi.fn(),
  release: vi.fn(),
  totalmem: vi.fn(),
  type: vi.fn(),
  execCommand: vi.fn(),
}));

vi.mock("node:fs/promises", () => ({ open: mocks.open, statfs: mocks.statfs }));
vi.mock("node:os", () => ({
  cpus: mocks.cpus,
  freemem: mocks.freemem,
  loadavg: mocks.loadavg,
  platform: mocks.platform,
  release: mocks.release,
  totalmem: mocks.totalmem,
  type: mocks.type,
}));
vi.mock("../../../utils/spawn.js", () => ({ execCommand: mocks.execCommand }));

const logger = pino({ level: "silent" });

function runtimeConfig(): DaemonRuntimeConfig {
  return {
    listen: "tcp://127.0.0.1:6767",
    getRelayConfig: () => ({
      enabled: true,
      endpoint: "https://relay.example/connect?token=relay-secret",
      publicEndpoint: "https://public.example/mcp?key=public-secret",
      useTls: true,
      publicUseTls: true,
    }),
  };
}

function websocketSnapshot(): DaemonWebSocketRuntimeDiagnosticSnapshot {
  return {
    collectedAt: "2026-12-30T02:00:00.000Z",
    final: false,
    windowMs: 60_000,
    counters: {
      connectedAwaitingHello: 1,
      helloResumed: 2,
      helloNew: 3,
      pendingDisconnected: 4,
      sessionDisconnectedWaitingReconnect: 5,
      sessionSocketDisconnectedAttached: 6,
      sessionCleanup: 7,
      validationFailed: 8,
      relayBinaryBeforeHelloDropped: 9,
      binaryBeforeHelloRejected: 10,
      pendingMessageRejectedBeforeHello: 11,
      missingConnectionForMessage: 12,
      unexpectedHelloOnActiveConnection: 13,
      relayExternalSocketAttached: 14,
      originRejected: 15,
      hostRejected: 16,
      applicationJsonRejected: 17,
      applicationBinaryRejected: 18,
    },
    inboundMessageTypesTop: [["status", 4]],
    inboundSessionRequestTypesTop: [["diagnostics.request", 2]],
    outboundMessageTypesTop: [["diagnostics.response", 2]],
    outboundSessionMessageTypesTop: [["agent_stream", 3]],
    outboundAgentStreamTypesTop: [["assistant_message", 3]],
    outboundAgentStreamAgentsTop: [["agent-1", 3]],
    outboundBinaryFrameTypesTop: [["terminal", 1]],
    bufferedAmount: { p95: 2048, max: 4096 },
    latency: [{ type: "diagnostics.request", count: 2, minMs: 2, maxMs: 7, p50Ms: 4, totalMs: 11 }],
    sessions: { activeConnections: 2, externalSessionKeys: 1, reconnectGraceSessions: 1 },
    sockets: { activeSockets: 2, pendingConnections: 1 },
    eventLoopDelay: { p50Ms: 1.2, p99Ms: 4.8, maxMs: 8.1 },
    uptimeSeconds: 125,
    memory: { rss: 1000, heapTotal: 800, heapUsed: 500, external: 100, arrayBuffers: 25 },
    runtime: {
      terminalDirectorySubscriptionCount: 2,
      terminalSubscriptionCount: 3,
      inflightRequests: 4,
      peakInflightRequests: 5,
      checkoutDiffTargetCount: 6,
      checkoutDiffSubscriptionCount: 7,
      checkoutDiffWatcherCount: 8,
      checkoutDiffFallbackRefreshTargetCount: 9,
    },
    agents: {
      total: 3,
      byLifecycle: { idle: 2, running: 1 },
      withActiveForegroundTurn: 1,
      timelineStats: { totalItems: 20, maxItemsPerAgent: 9 },
    },
    git: {},
  };
}

function baseOptions(overrides: Partial<DaemonDiagnosticsOptions> = {}): DaemonDiagnosticsOptions {
  return {
    paseoHome: "/offline/paseo-home",
    serverId: "server-aq210",
    daemonVersion: "0.22.4",
    daemonRuntimeConfig: runtimeConfig(),
    listAgents: () => [],
    listProjects: async () => [],
    listWorkspaces: async () => [],
    listProviderAvailability: async () => [],
    getWebSocketRuntimeMetrics: () => null,
    logger,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.statfs.mockResolvedValue({ bavail: 10, bsize: 1024, blocks: 20 });
  mocks.cpus.mockReturnValue([{}, {}, {}]);
  mocks.freemem.mockReturnValue(4096);
  mocks.loadavg.mockReturnValue([1.234, 2.345, 3.456]);
  mocks.platform.mockReturnValue("linux");
  mocks.release.mockReturnValue("6.1-test");
  mocks.totalmem.mockReturnValue(8192);
  mocks.type.mockReturnValue("Linux");
  mocks.execCommand.mockImplementation(async (command: string) =>
    command === "git"
      ? { stdout: "git version 2.45.0", stderr: "" }
      : { stdout: "", stderr: "gh unavailable" },
  );
  mocks.open.mockResolvedValue({
    stat: async () => ({ size: 30 }),
    read: async (buffer: Buffer) => {
      buffer.write("line one\ntoken=log-secret\nline three");
      return { bytesRead: 30, buffer };
    },
    close: async () => {},
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("daemon diagnostics upstream AQ70 Wave210", () => {
  test("projects synthetic runtime, inventory, provider, websocket, tool, and log state with redaction", async () => {
    const project = createPersistedProjectRecord({
      projectId: "project-active",
      rootPath: "/offline/project",
      kind: "git",
      displayName: "Active project",
      createdAt: "2026-12-29T00:00:00.000Z",
      updatedAt: "2026-12-30T00:00:00.000Z",
    });
    const archivedProject = createPersistedProjectRecord({
      projectId: "project-archived",
      rootPath: "/offline/archived",
      kind: "git",
      displayName: "Archived project",
      createdAt: "2026-12-28T00:00:00.000Z",
      updatedAt: "2026-12-29T00:00:00.000Z",
      archivedAt: "2026-12-29T00:00:00.000Z",
    });
    const workspace = createPersistedWorkspaceRecord({
      workspaceId: "workspace-active",
      projectId: project.projectId,
      cwd: "/offline/project",
      kind: "directory",
      displayName: "Active workspace",
      createdAt: "2026-12-30T00:00:00.000Z",
      updatedAt: "2026-12-30T00:00:00.000Z",
    });
    const archivedWorkspace = createPersistedWorkspaceRecord({
      workspaceId: "workspace-archived",
      projectId: archivedProject.projectId,
      cwd: "/offline/archived",
      kind: "worktree",
      displayName: "Archived workspace",
      createdAt: "2026-12-29T00:00:00.000Z",
      updatedAt: "2026-12-29T00:00:00.000Z",
      archivedAt: "2026-12-30T00:00:00.000Z",
    });
    const diagnostic = await collectDaemonDiagnostics(
      baseOptions({
        getObservationMetrics: () => ({ requests: 4, failures: 1 }),
        listProjects: async () => [project, archivedProject],
        listWorkspaces: async () => [workspace, archivedWorkspace],
        listProviderAvailability: async () => [
          { provider: "codex", available: true, error: null },
          { provider: "claude", available: false, error: "offline catalog" },
        ],
        getWebSocketRuntimeMetrics: websocketSnapshot,
      }),
    );

    expect(diagnostic).toContain("Paseo diagnostics");
    expect(diagnostic).toContain("Server ID: server-aq210");
    expect(diagnostic).toContain("Session observations\n  requests: 4\n  failures: 1");
    expect(diagnostic).toContain("Projects: 1 active / 2 total");
    expect(diagnostic).toContain("Workspaces: 1 active / 2 total");
    expect(diagnostic).toContain("Workspaces by kind: directory=1");
    expect(diagnostic).toContain("Total: 2");
    expect(diagnostic).toContain("Available: 1");
    expect(diagnostic).toContain("Unavailable: claude (offline catalog)");
    expect(diagnostic).toContain("Collected at: 2026-12-30T02:00:00.000Z");
    expect(diagnostic).toContain("Latency: diagnostics.request count=2 p50=4ms max=7ms total=11ms");
    expect(diagnostic).toContain("git: git version 2.45.0");
    expect(diagnostic).toContain("gh: gh unavailable");
    expect(diagnostic).toContain("line one");
    expect(diagnostic).not.toContain("log-secret");
    expect(diagnostic).not.toContain("relay-secret");
    expect(diagnostic).not.toContain("public-secret");
  });

  test("keeps a complete diagnostic projection when each external section fails", async () => {
    const failure = new Error("synthetic unavailable");
    const diagnostic = await collectDaemonDiagnostics(
      baseOptions({
        daemonRuntimeConfig: undefined,
        listProjects: async () => {
          throw failure;
        },
        listWorkspaces: async () => {
          throw failure;
        },
        listProviderAvailability: async () => {
          throw failure;
        },
        getWebSocketRuntimeMetrics: () => {
          throw failure;
        },
      }),
    );

    expect(diagnostic).toContain("Paseo diagnostics");
    expect(diagnostic).toContain("Runtime config\n  Listen: not configured");
    expect(diagnostic).toContain("Agents\n  Total: 0");
    expect(diagnostic).toContain("Workspaces\n  Error: synthetic unavailable");
    expect(diagnostic).toContain("Providers\n  Error: synthetic unavailable");
    expect(diagnostic).toContain("WebSocket runtime metrics\n  Error: synthetic unavailable");
    expect(diagnostic).toContain("Daemon log tail");
    expect(diagnostic).toContain("Error: synthetic unavailable");
  });

  test("redacts runtime endpoints, URL credentials, and key-like values without changing safe text", () => {
    const result = redactDiagnostic(
      'safe paseo://host/path token=abc password: "secret" relayKey=xyz',
      {
        daemonRuntimeConfig: runtimeConfig(),
      },
    );

    expect(result).toBe(
      "safe paseo://[redacted] token=[redacted] password: [redacted] relayKey=[redacted]",
    );
  });
});
