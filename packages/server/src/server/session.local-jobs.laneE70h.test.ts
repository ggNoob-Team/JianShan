import pino from "pino";
import { FileObserver } from "./file-explorer/observer.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import { ProjectIconStore } from "../utils/project-custom-icon.js";
import { afterEach, describe, expect, test } from "vitest";
import type { LocalJobSnapshot } from "@getpaseo/protocol/messages";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import type { LocalJobService } from "./local-jobs/local-job-service.js";
import { Session, type SessionOptions } from "./session.js";
import type { SessionOutboundMessage } from "./messages.js";

import { createStub } from "./test-utils/class-mocks.js";
import type {
  ProjectRegistry,
  PersistedWorkspaceRecord,
  WorkspaceRegistry,
} from "./workspace-registry.js";

import { createAgentMessageDelivery } from "./agent/agent-messages/index.js";
import { createMemoryAgentMessageQueueStore } from "./agent/agent-messages/internal/memory-store.js";
import type { AgentManager } from "./agent/agent-manager.js";
import type { AgentStorage } from "./agent/agent-storage.js";
import { ProviderSnapshotManager } from "./agent/provider-snapshot-manager.js";
import { CreationService } from "./creation/index.js";
import type { CheckoutDiffManager } from "./checkout-diff-manager.js";
import type { DaemonConfigStore } from "./daemon-config-store.js";
import type { DownloadTokenStore } from "./file-download/token-store.js";
import type { PushNotifications } from "./push/index.js";
import type { ScheduleService } from "./schedule/service.js";
import { createTempDirSync } from "../test-utils/temp-dir.js";

function asAgentManager(stub: { [K in keyof AgentManager]?: unknown } = {}): AgentManager {
  return createStub<AgentManager>({
    listAgents: () => [],
    listProviderSubagentActivity: () => [],
    getAgent: () => null,
    getRetiredInternalAgent: () => null,
    subscribe: () => () => {},
    onStop: () => () => {},
    hasInFlightRun: () => false,
    canSteer: () => false,
    hasPendingPermissions: () => false,
    releasePendingTurnClaim: () => {},
    setQueuedFollowUpHook: () => {},
    tryRunOutOfBand: async () => false,
    listProviderAvailability: async () => [],
    getRegisteredProviderIds: () => [],
    unarchiveSnapshot: async () => false,
    ...stub,
  });
}
function asAgentStorage(stub: { [K in keyof AgentStorage]?: unknown } = {}): AgentStorage {
  return createStub<AgentStorage>({
    get: async () => null,
    listAll: async () => [],
    listActive: async () => [],
    listByProviderSession: async () => [],
    listByWorkspace: async () => [],
    onRecordChange: () => () => {},
    ...stub,
  });
}
function asCheckoutDiffManager(
  stub: { [K in keyof CheckoutDiffManager]?: unknown } = {},
): CheckoutDiffManager {
  return createStub<CheckoutDiffManager>({ scheduleRefreshForCwd: () => {}, ...stub });
}
function asDaemonConfigStore(
  stub: { [K in keyof DaemonConfigStore]?: unknown } = {},
): DaemonConfigStore {
  return createStub<DaemonConfigStore>({
    get: () => ({ mcp: { injectIntoAgents: false }, providers: {} }),
    onChange: () => () => {},
    ...stub,
  });
}
function asDownloadTokenStore(
  stub: { [K in keyof DownloadTokenStore]?: unknown } = {},
): DownloadTokenStore {
  return createStub<DownloadTokenStore>(stub);
}
function asPushNotifications(
  stub: { [K in keyof PushNotifications]?: unknown } = {},
): PushNotifications {
  return createStub<PushNotifications>(stub);
}
function asScheduleService(stub: { [K in keyof ScheduleService]?: unknown } = {}): ScheduleService {
  return createStub<ScheduleService>(stub);
}
function createAgentMessageDeliveryStub(): SessionOptions["agentMessages"] {
  return createAgentMessageDelivery({
    store: createMemoryAgentMessageQueueStore(),
    dispatch: async (request) => {
      request.admit();
      return "turn_started";
    },
    onError: () => {},
  });
}
function createTestCreationService(): SessionOptions["creationService"] {
  return new CreationService(
    createTempDirSync("session-creation-inline-"),
    pino({ level: "silent" }),
  );
}
function createProviderSnapshotManagerStub(): { manager: ProviderSnapshotManager } {
  return {
    manager: createStub<ProviderSnapshotManager>({
      supportsConfigRequiredProvider: () => false,
      listRegisteredProviderIds: () => [],
      validateAgentConfiguration: async () => [],
      getSnapshot: () => ({ cwd: "paseo:global", records: [] }),
      destroy: () => {},
    }),
  };
}

const sessions: Session[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.cleanup()));
});

const workspace: PersistedWorkspaceRecord = {
  workspaceId: "workspace-local-job",
  projectId: "project-local-job",
  cwd: "/tmp/lane-e70h-workspace",
  kind: "directory",
  displayName: "Offline workspace",
  title: null,
  branch: null,
  worktreeRoot: null,
  baseBranch: null,
  isPaseoOwnedWorktree: false,
  isPaseoOwnedDirectory: false,
  metadata: {},
  mainRepoRoot: null,
  createdAt: "2026-12-28T00:00:00.000Z",
  updatedAt: "2026-12-28T00:00:00.000Z",
  archivedAt: null,
  autoArchivedChangeRequestUrl: null,
  pinnedAt: null,
  labels: [],
  background: false,
};

function createSessionFixture(localJobService: LocalJobService) {
  const messages: SessionOutboundMessage[] = [];
  const session = new Session({
    clientId: "lane-e70h-local-job",
    clientName: "Lane E70h local jobs",
    clientType: "browser",
    permissions: OWNER_PERMISSIONS,
    onMessage: (message) => messages.push(message),
    logger: pino({ level: "silent" }),
    downloadTokenStore: asDownloadTokenStore(),
    pushNotifications: asPushNotifications(),
    paseoHome: "/tmp/paseo-lane-e70h-local-job",
    localJobService,
    agentManager: asAgentManager({
      listAgents: () => [],
      listProviderSubagentActivity: () => [],
      subscribe: () => () => {},
      getAgent: () => null,
    }),
    agentStorage: asAgentStorage({ get: async () => null, listAll: async () => [] }),
    messageReceipts: createStub<SessionOptions["messageReceipts"]>({}),
    agentMessages: createAgentMessageDeliveryStub(),
    creationService: createTestCreationService(),
    workspaceFileObserver: new FileObserver(),
    projectConfigStore: createStub<SessionOptions["projectConfigStore"]>({}),
    projectIconStore: new ProjectIconStore({ paseoHome: "/tmp/paseo-lane-e70h-local-job" }),
    workspaceRuntimeStore: createWorkspaceRuntimeStore(),
    projectRegistry: createStub<ProjectRegistry>({
      list: async () => [],
      subscribeToMutations: () => () => {},
    }),
    workspaceRegistry: createStub<WorkspaceRegistry>({
      listActive: async () => [workspace],
      listAll: async () => [workspace],
      get: async (workspaceId: string) =>
        workspaceId === workspace.workspaceId ? workspace : null,
      subscribeToMutations: () => () => {},
    }),
    scheduleService: asScheduleService(),
    checkoutDiffManager: asCheckoutDiffManager({ scheduleRefreshForCwd: () => {} }),
    workspaceGitService: createStub<SessionOptions["workspaceGitService"]>({}),
    workspaceAutoName: createStub<SessionOptions["workspaceAutoName"]>({
      scheduleForDirectory: () => {},
      scheduleForWorktree: () => {},
    }),
    daemonConfigStore: asDaemonConfigStore({
      get: () => ({ mcp: { injectIntoAgents: false }, providers: {} }),
      onChange: () => () => {},
    }),
    providerSnapshotManager: createProviderSnapshotManagerStub().manager,
    stt: null,
    tts: null,
    terminalManager: null,
  });
  sessions.push(session);
  return { messages, session };
}

function snapshot(status: LocalJobSnapshot["status"] = "running"): LocalJobSnapshot {
  return {
    jobId: "local-job-lane-e",
    workspaceId: "",
    scope: "system",
    command: "offline-command",
    args: ["--deterministic"],
    status,
    startedAt: "2026-12-28T00:00:00.000Z",
    finishedAt: status === "running" ? null : "2026-12-28T00:00:01.000Z",
    exitCode: status === "succeeded" ? 0 : null,
    signal: null,
    outputTail: ["offline output"],
    error: status === "canceled" ? "Canceled by remote requester" : null,
  };
}

describe("Session lane E70h local job RPC chains", () => {
  test("starts, reads, cancels, and waits for one in-memory system job", async () => {
    let current = snapshot();
    const calls: string[] = [];
    const localJobService: LocalJobService = {
      start: async (input) => {
        calls.push(`start:${input.scope}:${input.command}:${input.args.join(",")}`);
        return current;
      },
      get: (jobId) => {
        calls.push(`get:${jobId}`);
        return jobId === current.jobId ? current : null;
      },
      cancel: async (jobId) => {
        calls.push(`cancel:${jobId}`);
        current = snapshot("canceled");
        return current;
      },
      wait: async (jobId, timeoutMs) => {
        calls.push(`wait:${jobId}:${timeoutMs}`);
        return jobId === current.jobId ? current : null;
      },
    };
    const fixture = createSessionFixture(localJobService);

    await fixture.session.handleMessage({
      type: "local.job.start.request",
      requestId: "job-start",
      scope: "system",
      command: "offline-command",
      args: ["--deterministic"],
    });
    await fixture.session.handleMessage({
      type: "local.job.get.request",
      requestId: "job-get",
      jobId: current.jobId,
    });
    await fixture.session.handleMessage({
      type: "local.job.cancel.request",
      requestId: "job-cancel",
      jobId: current.jobId,
    });
    await fixture.session.handleMessage({
      type: "local.job.wait.request",
      requestId: "job-wait",
      jobId: current.jobId,
      timeoutMs: 250,
    });

    expect(calls).toEqual([
      "start:system:offline-command:--deterministic",
      "get:local-job-lane-e",
      "cancel:local-job-lane-e",
      "wait:local-job-lane-e:250",
    ]);
    expect(fixture.messages).toEqual([
      { type: "local.job.start.response", payload: { requestId: "job-start", job: snapshot() } },
      {
        type: "local.job.get.response",
        payload: { requestId: "job-get", job: snapshot(), error: null },
      },
      {
        type: "local.job.cancel.response",
        payload: { requestId: "job-cancel", job: snapshot("canceled"), error: null },
      },
      {
        type: "local.job.wait.response",
        payload: { requestId: "job-wait", job: snapshot("canceled"), error: null },
      },
    ]);
  });

  test("rejects invalid workspace placements before invoking the local job service", async () => {
    let starts = 0;
    const fixture = createSessionFixture({
      start: async () => {
        starts += 1;
        return snapshot();
      },
      get: () => null,
      cancel: async () => null,
      wait: async () => null,
    });

    await fixture.session.handleMessage({
      type: "local.job.start.request",
      requestId: "job-invalid-placement",
      workspaceId: "missing-workspace",
      command: "offline-command",
      args: [],
    });

    expect(starts).toBe(0);
    expect(fixture.messages).toEqual([
      {
        type: "rpc_error",
        payload: {
          requestId: "job-invalid-placement",
          requestType: "local.job.start.request",
          error: "Request failed: Workspace not found: missing-workspace",
          code: "handler_error",
        },
      },
      {
        type: "activity_log",
        payload: {
          id: expect.any(String),
          timestamp: expect.any(Date),
          type: "error",
          content: "Error: Workspace not found: missing-workspace",
        },
      },
    ]);
  });
});
