import { arch, platform } from "node:os";
import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";
import { CLIENT_CAPS } from "@getpaseo/protocol/client-capabilities";
import type { StoredSchedule } from "@getpaseo/protocol/schedule/types";
import type { AgentManagerEvent } from "./agent/agent-manager.js";
import type { ScheduleService } from "./schedule/service.js";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import { Session, type SessionOptions } from "./session.js";
import type { SessionOutboundMessage } from "./messages.js";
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
import type { WorkspaceGitService } from "./workspace-git-service.js";
import { FileObserver } from "./file-explorer/observer.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import { createTestProjectConfigStore } from "../test-utils/project-config-store.js";
import { createTempDirSync } from "../test-utils/temp-dir.js";
import { createStub } from "./test-utils/class-mocks.js";
import {
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
  type PersistedProjectRecord,
  type PersistedWorkspaceRecord,
  type ProjectMutation,
  type ProjectRegistry,
  type WorkspaceMutation,
  type WorkspaceRegistry,
} from "./workspace-registry.js";

export function asAgentManager(stub: { [K in keyof AgentManager]?: unknown } = {}): AgentManager {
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

export function asAgentStorage(stub: { [K in keyof AgentStorage]?: unknown } = {}): AgentStorage {
  return createStub<AgentStorage>({
    get: async () => null,
    listAll: async () => [],
    listActive: async () => [],
    lastUserMessageAtByWorkspace: async () => new Map(),
    listByProviderSession: async () => [],
    listByWorkspace: async () => [],
    onRecordChange: () => () => {},
    ...stub,
  });
}

export function asCheckoutDiffManager(
  stub: { [K in keyof CheckoutDiffManager]?: unknown } = {},
): CheckoutDiffManager {
  return createStub<CheckoutDiffManager>({
    scheduleRefreshForCwd: () => {},
    ...stub,
  });
}

export function asDaemonConfigStore(
  stub: { [K in keyof DaemonConfigStore]?: unknown } = {},
): DaemonConfigStore {
  return createStub<DaemonConfigStore>({
    get: () => ({ mcp: { injectIntoAgents: false }, providers: {} }),
    onChange: () => () => {},
    ...stub,
  });
}

export function asDownloadTokenStore(
  stub: { [K in keyof DownloadTokenStore]?: unknown } = {},
): DownloadTokenStore {
  return createStub<DownloadTokenStore>(stub);
}

export function asPushNotifications(
  stub: { [K in keyof PushNotifications]?: unknown } = {},
): PushNotifications {
  return createStub<PushNotifications>(stub);
}

export function asScheduleService(
  stub: { [K in keyof ScheduleService]?: unknown } = {},
): ScheduleService {
  return createStub<ScheduleService>(stub);
}

export function asWorkspaceGitService(
  stub: { [K in keyof WorkspaceGitService]?: unknown } = {},
): WorkspaceGitService {
  return createStub<WorkspaceGitService>({ getGitSnapshot: async () => null, ...stub });
}

export function createMessageReceiptsStub(): SessionOptions["messageReceipts"] {
  return {
    send: async (input) => {
      await input.send(async () => {});
    },
    accept: (input) => input.admit(),
  };
}

export function createAgentMessageDeliveryStub(): SessionOptions["agentMessages"] {
  return createAgentMessageDelivery({
    store: createMemoryAgentMessageQueueStore(),
    dispatch: async (request) => {
      request.admit();
      return "turn_started";
    },
    onError: () => {},
  });
}

export function createTestCreationService(): SessionOptions["creationService"] {
  const directory = createTempDirSync("session-creation-migrated-");
  return new CreationService(directory, pino({ level: "silent" }));
}

export function createProviderSnapshotManagerStub(): { manager: ProviderSnapshotManager } {
  let manager: ProviderSnapshotManager;
  manager = createStub<ProviderSnapshotManager>({
    supportsConfigRequiredProvider: () => false,
    listRegisteredProviderIds: () => [],
    validateAgentConfiguration: async () => [],
    getSnapshot: () => ({ cwd: "paseo:global", records: [] }),
    destroy: () => {},
    on: () => manager,
    off: () => manager,
  });
  return { manager };
}

export function findByType<T extends SessionOutboundMessage["type"]>(
  messages: readonly SessionOutboundMessage[],
  type: T,
): Extract<SessionOutboundMessage, { type: T }> | undefined {
  return messages.find(
    (message): message is Extract<SessionOutboundMessage, { type: T }> => message.type === type,
  );
}

const sessions: Session[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.cleanup()));
});

function project(projectId: string, customName: string | null = null): PersistedProjectRecord {
  return createPersistedProjectRecord({
    projectId,
    rootPath: `/tmp/${projectId}`,
    kind: "non_git",
    displayName: projectId,
    customName,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  });
}

function makeWorkspaceRecord(workspaceId: string, projectId: string): PersistedWorkspaceRecord {
  return createPersistedWorkspaceRecord({
    workspaceId,
    projectId,
    cwd: `/tmp/${workspaceId}`,
    kind: "directory",
    displayName: workspaceId,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  });
}

function schedule(id: string): StoredSchedule {
  return {
    id,
    name: "Nightly check",
    prompt: "Check the repository",
    cadence: { type: "every", everyMs: 60_000 },
    target: { type: "agent", agentId: "11111111-1111-4111-8111-111111111111" },
    status: "active",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    nextRunAt: "2026-12-01T00:01:00.000Z",
    lastRunAt: null,
    pausedAt: null,
    expiresAt: null,
    maxRuns: null,
    runs: [
      {
        id: "run-1",
        scheduledFor: "2026-12-01T00:01:00.000Z",
        startedAt: "2026-12-01T00:01:01.000Z",
        endedAt: "2026-12-01T00:01:03.000Z",
        status: "succeeded",
        agentId: "11111111-1111-4111-8111-111111111111",
        output: "done",
        error: null,
      },
    ],
  };
}

interface SessionFixtureOptions {
  projects?: PersistedProjectRecord[];
  workspaces?: PersistedWorkspaceRecord[];
  listProjects?: () => Promise<PersistedProjectRecord[]>;
  listWorkspaces?: () => Promise<PersistedWorkspaceRecord[]>;
  scheduleService?: SessionOptions["scheduleService"];
  sourceRouting?: boolean;
}

function createSessionFixture(options: SessionFixtureOptions = {}) {
  const messages: SessionOutboundMessage[] = [];
  const targeted: Array<{ source: object; message: SessionOutboundMessage }> = [];
  const projects = options.projects ?? [];
  const workspaces = options.workspaces ?? [];
  let projectMutationListener:
    | Parameters<NonNullable<ProjectRegistry["subscribeToMutations"]>>[0]
    | undefined;
  let workspaceMutationListener:
    | Parameters<NonNullable<WorkspaceRegistry["subscribeToMutations"]>>[0]
    | undefined;
  let projectUnsubscribeCount = 0;
  let workspaceUnsubscribeCount = 0;

  const projectRegistry = createStub<ProjectRegistry>({
    list: options.listProjects ?? (async () => projects),
    get: async (projectId: string) =>
      projects.find((candidate) => candidate.projectId === projectId) ?? null,
    subscribeToMutations: (listener: (mutation: ProjectMutation) => Promise<void> | void) => {
      projectMutationListener = listener;
      return () => {
        projectUnsubscribeCount += 1;
        projectMutationListener = undefined;
      };
    },
  });
  const workspaceRegistry = createStub<WorkspaceRegistry>({
    listAll: options.listWorkspaces ?? (async () => workspaces),
    listActive:
      options.listWorkspaces ??
      (async () => workspaces.filter((workspace) => !workspace.archivedAt)),
    get: async (workspaceId: string) =>
      workspaces.find((candidate) => candidate.workspaceId === workspaceId) ?? null,
    subscribeToMutations: (listener: (mutation: WorkspaceMutation) => Promise<void> | void) => {
      workspaceMutationListener = listener;
      return () => {
        workspaceUnsubscribeCount += 1;
        workspaceMutationListener = undefined;
      };
    },
    subscribeBeforePublish: () => () => {},
  });
  const agentManager = asAgentManager({
    listAgents: () => [],
    listProviderSubagentActivity: () => [],
    subscribe: (_listener: (event: AgentManagerEvent) => void) => () => {},
    getAgent: () => null,
  });
  const session = new Session({
    clientId: "rpc-coverage-client",
    clientName: "RPC coverage",
    clientType: "browser",
    permissions: OWNER_PERMISSIONS,
    onMessage: (message) => messages.push(message),
    ...(options.sourceRouting
      ? {
          onMessageToSource: (source: object, message: SessionOutboundMessage) => {
            targeted.push({ source, message });
          },
        }
      : {}),
    logger: pino({ level: "silent" }),
    downloadTokenStore: asDownloadTokenStore(),
    pushNotifications: asPushNotifications(),
    paseoHome: "/tmp/paseo-rpc-coverage",
    agentManager,
    agentStorage: asAgentStorage({ get: async () => null }),
    messageReceipts: createMessageReceiptsStub(),
    agentMessages: createAgentMessageDeliveryStub(),
    creationService: createTestCreationService(),
    projectRegistry,
    projectConfigStore: createTestProjectConfigStore(),
    projectIconStore: createStub<SessionOptions["projectIconStore"]>({
      getSnapshot: async () => ({ icon: null, revision: "" }),
    }),
    workspaceRegistry,
    scheduleService: options.scheduleService ?? asScheduleService(),
    checkoutDiffManager: asCheckoutDiffManager({ scheduleRefreshForCwd: () => {} }),
    workspaceGitService: asWorkspaceGitService({ getGitSnapshot: async () => null }),
    workspaceFileObserver: new FileObserver(),
    workspaceRuntimeStore: createWorkspaceRuntimeStore(),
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
  return {
    session,
    messages,
    targeted,
    projectMutationListener: () => projectMutationListener,
    workspaceMutationListener: () => workspaceMutationListener,
    getUnsubscribeCounts: () => ({ projectUnsubscribeCount, workspaceUnsubscribeCount }),
  };
}

function messageOf<T extends SessionOutboundMessage["type"]>(
  messages: SessionOutboundMessage[],
  type: T,
): Extract<SessionOutboundMessage, { type: T }> {
  const message = messages.find((candidate) => candidate.type === type);
  if (!message) throw new Error(`Missing ${type}`);
  return message as Extract<SessionOutboundMessage, { type: T }>;
}

describe("Session RPC coverage", () => {
  test("routes local runtime inspection through the real request dispatcher", async () => {
    const fixture = createSessionFixture({
      workspaces: [
        makeWorkspaceRecord("workspace-live", "project-live"),
        makeWorkspaceRecord("workspace-archived", "project-archived"),
      ],
      listWorkspaces: async () => [
        makeWorkspaceRecord("workspace-live", "project-live"),
        {
          ...makeWorkspaceRecord("workspace-archived", "project-archived"),
          archivedAt: "2026-12-02T00:00:00.000Z",
        },
      ],
    });

    await fixture.session.handleMessage({
      type: "local.runtime.inspect.request",
      requestId: "runtime-1",
    });

    expect(fixture.messages).toEqual([
      {
        type: "local.runtime.inspect.response",
        payload: {
          requestId: "runtime-1",
          runtime: {
            platform: platform(),
            arch: arch(),
            capabilities: [],
            workspaces: [
              {
                workspaceId: "workspace-live",
                cwd: "/tmp/workspace-live",
                title: "workspace-live",
              },
              {
                workspaceId: "workspace-archived",
                cwd: "/tmp/workspace-archived",
                title: "workspace-archived",
              },
            ],
          },
        },
      },
    ]);
  });

  test("returns a project list failure envelope when the registry rejects the request", async () => {
    const fixture = createSessionFixture({
      listProjects: async () => {
        throw new Error("project registry unavailable");
      },
    });

    await fixture.session.handleMessage({
      type: "project.list.request",
      requestId: "projects-fail",
    });

    expect(fixture.messages).toEqual([
      {
        type: "rpc_error",
        payload: {
          requestId: "projects-fail",
          requestType: "project.list.request",
          error: "project registry unavailable",
          code: "project_list_failed",
        },
      },
    ]);
  });

  test("lists schedules through Session and strips run history from summaries", async () => {
    const stored = schedule("schedule-1");
    const fixture = createSessionFixture({
      scheduleService: createStub<SessionOptions["scheduleService"]>({
        list: async () => [stored],
      }),
    });

    await fixture.session.handleMessage({ type: "schedule/list", requestId: "schedule-list-1" });

    expect(fixture.messages).toEqual([
      {
        type: "schedule/list/response",
        payload: {
          requestId: "schedule-list-1",
          error: null,
          schedules: [
            {
              id: stored.id,
              name: stored.name,
              prompt: stored.prompt,
              cadence: stored.cadence,
              target: stored.target,
              status: stored.status,
              createdAt: stored.createdAt,
              updatedAt: stored.updatedAt,
              nextRunAt: stored.nextRunAt,
              lastRunAt: stored.lastRunAt,
              pausedAt: stored.pausedAt,
              expiresAt: stored.expiresAt,
              maxRuns: stored.maxRuns,
            },
          ],
        },
      },
    ]);
  });

  test("creates a schedule through Session and maps a self target to an agent target", async () => {
    const created = schedule("schedule-created");
    let receivedTarget: unknown;
    const fixture = createSessionFixture({
      scheduleService: createStub<SessionOptions["scheduleService"]>({
        create: async (input: Parameters<ScheduleService["create"]>[0]) => {
          receivedTarget = input.target;
          return created;
        },
      }),
    });

    await fixture.session.handleMessage({
      type: "schedule/create",
      requestId: "schedule-create-1",
      prompt: "Run the check",
      cadence: { type: "every", everyMs: 60_000 },
      target: { type: "self", agentId: "11111111-1111-4111-8111-111111111111" },
      runOnCreate: false,
    });

    expect(receivedTarget).toEqual({
      type: "agent",
      agentId: "11111111-1111-4111-8111-111111111111",
    });
    expect(messageOf(fixture.messages, "schedule/create/response")).toEqual({
      type: "schedule/create/response",
      payload: {
        requestId: "schedule-create-1",
        error: null,
        schedule: {
          id: created.id,
          name: created.name,
          prompt: created.prompt,
          cadence: created.cadence,
          target: created.target,
          status: created.status,
          createdAt: created.createdAt,
          updatedAt: created.updatedAt,
          nextRunAt: created.nextRunAt,
          lastRunAt: created.lastRunAt,
          pausedAt: created.pausedAt,
          expiresAt: created.expiresAt,
          maxRuns: created.maxRuns,
        },
      },
    });
  });

  test("keeps an explicit event subscription source-scoped and releases it by request", async () => {
    const fixture = createSessionFixture({ sourceRouting: true });
    const source = {};
    fixture.session.updateClientCapabilities({ [CLIENT_CAPS.ownedSubscriptions]: true }, source);

    await fixture.session.handleMessage(
      {
        type: "session.events.set_subscription.request",
        requestId: "events-1",
        events: ["project.update"],
      },
      source,
    );
    const subscription = fixture.targeted.find(
      ({ message }) => message.type === "session.events.set_subscription.response",
    );
    if (!subscription || subscription.message.type !== "session.events.set_subscription.response")
      throw new Error("Missing event subscription response");
    const subscriptionId = subscription.message.payload.subscriptionId;
    if (!subscriptionId) throw new Error("Missing event subscription ID");

    fixture.targeted.length = 0;
    await fixture.session.emitProjectUpdate({ kind: "upsert", project: project("project-events") });

    expect(fixture.messages).toEqual([]);
    expect(fixture.targeted).toHaveLength(1);
    expect(fixture.targeted[0]).toMatchObject({
      source,
      message: {
        type: "project.update",
        payload: {
          kind: "upsert",
          project: { projectId: "project-events", projectDisplayName: "project-events" },
          subscriptionId,
        },
      },
    });

    await fixture.session.handleMessage(
      {
        type: "subscription.release.request",
        requestId: "events-release",
        subscriptionId,
      },
      source,
    );
    expect(fixture.targeted.at(-1)).toEqual({
      source,
      message: {
        type: "subscription.release.response",
        payload: {
          requestId: "events-release",
          subscriptionId,
        },
      },
    });
  });

  test("routes a source request reply to that source instead of the session broadcast", async () => {
    const fixture = createSessionFixture({ sourceRouting: true });
    const source = {};
    fixture.session.updateClientCapabilities({ [CLIENT_CAPS.ownedSubscriptions]: true }, source);

    await fixture.session.handleMessage(
      { type: "ping", requestId: "source-ping", clientSentAt: 42 },
      source,
    );

    expect(fixture.messages).toEqual([]);
    expect(fixture.targeted).toHaveLength(1);
    expect(fixture.targeted[0]).toMatchObject({
      source,
      message: {
        type: "pong",
        payload: { requestId: "source-ping", clientSentAt: 42 },
      },
    });
  });

  test("retains failed-request observers until explicit session cleanup releases them", async () => {
    let listCalls = 0;
    const fixture = createSessionFixture({
      listWorkspaces: async () => {
        listCalls += 1;
        if (listCalls === 1) throw new Error("workspace registry unavailable");
        return [];
      },
    });

    await fixture.session.handleMessage({
      type: "fetch_workspaces_request",
      requestId: "workspaces-fail",
      subscribe: {},
      page: { limit: 10 },
    });

    expect(fixture.messages).toEqual([
      {
        type: "rpc_error",
        payload: {
          requestId: "workspaces-fail",
          requestType: "fetch_workspaces_request",
          error: "workspace registry unavailable",
          code: "fetch_workspaces_failed",
        },
      },
    ]);
    expect(listCalls).toBe(2);
    await fixture.session.cleanup();
    expect(fixture.getUnsubscribeCounts()).toEqual({
      projectUnsubscribeCount: 3,
      workspaceUnsubscribeCount: 4,
    });
    expect(fixture.projectMutationListener()).toBeUndefined();
    expect(fixture.workspaceMutationListener()).toBeUndefined();
  });

  test("turns an unavailable local job start into a request error and visible activity log", async () => {
    const fixture = createSessionFixture();

    await fixture.session.handleMessage({
      type: "local.job.start.request",
      requestId: "job-unavailable",
      scope: "system",
      command: "printf",
      args: ["hello"],
    });

    expect(fixture.messages).toHaveLength(2);
    expect(fixture.messages[0]).toEqual({
      type: "rpc_error",
      payload: {
        requestId: "job-unavailable",
        requestType: "local.job.start.request",
        error: "Request failed: Local jobs are unavailable",
        code: "handler_error",
      },
    });
    expect(fixture.messages[1]).toMatchObject({
      type: "activity_log",
      payload: {
        type: "error",
        content: "Error: Local jobs are unavailable",
      },
    });
  });
});
