import pino from "pino";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { AgentManagerEvent } from "./agent/agent-manager.js";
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
import type { ScheduleService } from "./schedule/service.js";
import type { WorkspaceGitService } from "./workspace-git-service.js";
import { FileObserver } from "./file-explorer/observer.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import { createTestProjectConfigStore } from "../test-utils/project-config-store.js";
import { createTempDirSync } from "../test-utils/temp-dir.js";
import { createStub } from "./test-utils/class-mocks.js";
import type { WorkspaceAutoName } from "./workspace-auto-name.js";
import {
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
  type PersistedProjectRecord,
  type PersistedWorkspaceRecord,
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
    listByWorkspaces: async () => [],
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
      await request.admit();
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

function createWorkspace(
  workspaceId: string,
  projectId: string,
  updatedAt: string,
  archivedAt: string | null = null,
): PersistedWorkspaceRecord {
  return createPersistedWorkspaceRecord({
    workspaceId,
    projectId,
    cwd: `/tmp/${workspaceId}`,
    kind: "directory",
    displayName: workspaceId,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt,
    archivedAt,
  });
}

function createProject(
  projectId: string,
  archivedAt: string | null = null,
): PersistedProjectRecord {
  return createPersistedProjectRecord({
    projectId,
    rootPath: `/tmp/${projectId}`,
    kind: "non_git",
    displayName: projectId,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    archivedAt,
  });
}

interface SessionFixtureOptions {
  messages?: SessionOutboundMessage[];
  workspaces?: PersistedWorkspaceRecord[];
  projects?: PersistedProjectRecord[];
  workspaceRegistry?: WorkspaceRegistry;
  agentManager?: { [K in keyof SessionOptions["agentManager"]]?: unknown };
  onLifecycleIntent?: SessionOptions["onLifecycleIntent"];
}

function createSession(options: SessionFixtureOptions = {}): Session {
  const messages = options.messages ?? [];
  const workspaces = options.workspaces ?? [];
  const projects = options.projects ?? [];
  const workspaceRegistry =
    options.workspaceRegistry ??
    createStub<WorkspaceRegistry>({
      listAll: async () => workspaces,
      listActive: async () => workspaces.filter((workspace) => !workspace.archivedAt),
      get: async (workspaceId: string) =>
        workspaces.find((workspace) => workspace.workspaceId === workspaceId) ?? null,
      subscribeToMutations: () => () => {},
      subscribeBeforePublish: (_workspaceId: string) => () => {},
      isPublicationDeferred: () => false,
      isBroadcastDeferred: () => false,
    });
  const projectRegistry = createStub<SessionOptions["projectRegistry"]>({
    list: async () => projects,
    get: async (projectId: string) =>
      projects.find((project) => project.projectId === projectId) ?? null,
    subscribeToMutations: () => () => {},
  });
  const workspaceGitService = asWorkspaceGitService({
    getGitSnapshot: async () => null,
  });
  const agentManager = asAgentManager({
    listAgents: () => [],
    listProviderSubagentActivity: () => [],
    subscribe: () => () => {},
    getAgent: () => null,
    ...options.agentManager,
  });
  const session = new Session({
    clientId: "session-flow-client",
    clientName: "Test client",
    clientType: "browser",
    permissions: OWNER_PERMISSIONS,
    onMessage: (message) => messages.push(message),
    logger: pino({ level: "silent" }),
    downloadTokenStore: asDownloadTokenStore(),
    pushNotifications: asPushNotifications(),
    paseoHome: "/tmp/paseo-session-flows",
    agentManager,
    agentStorage: asAgentStorage({
      get: async () => null,
    }),
    messageReceipts: createMessageReceiptsStub(),
    agentMessages: createAgentMessageDeliveryStub(),
    creationService: createTestCreationService(),
    projectRegistry,
    projectConfigStore: createTestProjectConfigStore(),
    projectIconStore: createStub<SessionOptions["projectIconStore"]>({
      getSnapshot: async () => ({ icon: null, revision: "" }),
    }),
    workspaceRegistry,
    scheduleService: asScheduleService(),
    checkoutDiffManager: asCheckoutDiffManager({ scheduleRefreshForCwd: () => {} }),
    workspaceGitService,
    workspaceFileObserver: new FileObserver(),
    workspaceRuntimeStore: createWorkspaceRuntimeStore(),
    workspaceAutoName: createStub<WorkspaceAutoName>({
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
    onLifecycleIntent: options.onLifecycleIntent,
  });
  sessions.push(session);
  return session;
}

function responseOf<T extends SessionOutboundMessage["type"]>(
  messages: SessionOutboundMessage[],
  type: T,
): Extract<SessionOutboundMessage, { type: T }> {
  const message = findByType(messages, type);
  if (!message) {
    const error = messages.find((candidate) => candidate.type === "rpc_error");
    throw new Error(
      `Missing ${type} response; received ${error ? JSON.stringify(error) : "no messages"}`,
    );
  }
  return message;
}

describe("Session request and subscription flows", () => {
  test("answers ping with the request correlation and a shared server timestamp", async () => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSession({ messages });

    await session.handleMessage({
      type: "ping",
      requestId: "ping-1",
      clientSentAt: 123,
    });

    const response = responseOf(messages, "pong");
    expect(response).toEqual({
      type: "pong",
      payload: expect.objectContaining({
        requestId: "ping-1",
        clientSentAt: 123,
      }),
    });
    expect(response.payload.serverReceivedAt).toBe(response.payload.serverSentAt);
  });

  test("requests restart and preserves the client reason in both outputs", async () => {
    const messages: SessionOutboundMessage[] = [];
    const intents: Array<Parameters<NonNullable<SessionOptions["onLifecycleIntent"]>>[0]> = [];
    const session = createSession({
      messages,
      onLifecycleIntent: (intent) => intents.push(intent),
    });

    await session.handleMessage({
      type: "restart_server_request",
      requestId: "restart-1",
      reason: "  update available  ",
    });

    expect(responseOf(messages, "status")).toEqual({
      type: "status",
      payload: {
        status: "restart_requested",
        clientId: "session-flow-client",
        reason: "  update available  ",
        requestId: "restart-1",
      },
    });
    expect(intents).toEqual([
      {
        type: "restart",
        clientId: "session-flow-client",
        keepTerminals: true,
        requestId: "restart-1",
        reason: "update available",
      },
    ]);
  });

  test("requests shutdown with the daemon-owned shutdown reason", async () => {
    const messages: SessionOutboundMessage[] = [];
    const intents: Array<Parameters<NonNullable<SessionOptions["onLifecycleIntent"]>>[0]> = [];
    const session = createSession({
      messages,
      onLifecycleIntent: (intent) => intents.push(intent),
    });

    await session.handleMessage({ type: "shutdown_server_request", requestId: "shutdown-1" });

    expect(responseOf(messages, "status")).toEqual({
      type: "status",
      payload: {
        status: "shutdown_requested",
        clientId: "session-flow-client",
        requestId: "shutdown-1",
      },
    });
    expect(intents).toEqual([
      {
        type: "shutdown",
        clientId: "session-flow-client",
        keepTerminals: false,
        requestId: "shutdown-1",
        reason: "client_shutdown_rpc",
      },
    ]);
  });

  test("returns the first workspace page in deterministic id order", async () => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSession({
      messages,
      workspaces: [
        createWorkspace("workspace-c", "project-1", "2026-12-03T00:00:00.000Z"),
        createWorkspace("workspace-a", "project-1", "2026-12-01T00:00:00.000Z"),
        createWorkspace("workspace-b", "project-1", "2026-12-02T00:00:00.000Z"),
      ],
      projects: [createProject("project-1")],
    });

    await session.handleMessage({
      type: "fetch_workspaces_request",
      requestId: "workspaces-1",
      sort: [{ key: "name", direction: "asc" }],
      page: { limit: 2 },
      subscribe: {},
    });

    const response = responseOf(messages, "fetch_workspaces_response");
    expect(response.payload.entries.map((entry) => entry.id)).toEqual([
      "workspace-a",
      "workspace-b",
    ]);
    expect(response.payload.pageInfo).toMatchObject({ hasMore: true, prevCursor: null });
    expect(response.payload.pageInfo.nextCursor).toEqual(expect.any(String));
  });

  test("continues workspace pagination from the returned cursor without repeating the boundary", async () => {
    const messages: SessionOutboundMessage[] = [];
    const workspaces = [
      createWorkspace("workspace-a", "project-1", "2026-12-01T00:00:00.000Z"),
      createWorkspace("workspace-b", "project-1", "2026-12-02T00:00:00.000Z"),
      createWorkspace("workspace-c", "project-1", "2026-12-03T00:00:00.000Z"),
    ];
    const session = createSession({ messages, workspaces, projects: [createProject("project-1")] });

    await session.handleMessage({
      type: "fetch_workspaces_request",
      requestId: "workspaces-first",
      sort: [{ key: "name", direction: "asc" }],
      page: { limit: 2 },
    });
    const first = responseOf(messages, "fetch_workspaces_response");
    messages.length = 0;

    await session.handleMessage({
      type: "fetch_workspaces_request",
      requestId: "workspaces-second",
      sort: [{ key: "name", direction: "asc" }],
      page: { limit: 2, cursor: first.payload.pageInfo.nextCursor ?? "" },
    });

    const second = responseOf(messages, "fetch_workspaces_response");
    expect(second.payload.entries.map((entry) => entry.id)).toEqual(["workspace-c"]);
    expect(second.payload.pageInfo).toEqual({
      hasMore: false,
      nextCursor: null,
      prevCursor: first.payload.pageInfo.nextCursor,
      totalCount: 3,
    });
    expect(second.payload.emptyProjects).toEqual([]);
  });

  test("does not return archived workspaces and includes an empty active project on page one", async () => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSession({
      messages,
      workspaces: [
        createWorkspace("workspace-live", "project-live", "2026-12-03T00:00:00.000Z"),
        createWorkspace(
          "workspace-archived",
          "project-empty",
          "2026-12-02T00:00:00.000Z",
          "2026-12-04T00:00:00.000Z",
        ),
      ],
      projects: [createProject("project-live"), createProject("project-empty")],
    });

    await session.handleMessage({
      type: "fetch_workspaces_request",
      requestId: "workspaces-active",
      page: { limit: 10 },
    });

    const response = responseOf(messages, "fetch_workspaces_response");
    expect(response.payload.entries.map((entry) => entry.id)).toEqual(["workspace-live"]);
    expect(response.payload.emptyProjects.map((project) => project.projectId)).toEqual([
      "project-empty",
    ]);
  });

  test("turns a malformed workspace cursor into a protocol error instead of throwing", async () => {
    const messages: SessionOutboundMessage[] = [];
    const session = createSession({
      messages,
      workspaces: [createWorkspace("workspace-a", "project-1", "2026-12-01T00:00:00.000Z")],
      projects: [createProject("project-1")],
    });

    await session.handleMessage({
      type: "fetch_workspaces_request",
      requestId: "workspaces-invalid-cursor",
      page: { limit: 1, cursor: "not-a-cursor" },
    });

    expect(responseOf(messages, "rpc_error")).toEqual({
      type: "rpc_error",
      payload: {
        requestId: "workspaces-invalid-cursor",
        requestType: "fetch_workspaces_request",
        error: "Invalid fetch_workspaces cursor",
        code: "invalid_cursor",
      },
    });
  });

  test("bootstraps a workspace subscription and forwards a later registry upsert", async () => {
    const messages: SessionOutboundMessage[] = [];
    const initial = createWorkspace("workspace-a", "project-1", "2026-12-01T00:00:00.000Z");
    let currentWorkspace = initial;
    let mutationListener: (mutation: WorkspaceMutation) => Promise<void> | void = () => {
      throw new Error("Workspace mutation listener was not registered");
    };
    let beforePublishListener: ((workspaceId: string) => Promise<void> | void) | undefined;
    const unsubscribe = vi.fn();
    const workspaceRegistry = createStub<WorkspaceRegistry>({
      listAll: async () => [currentWorkspace],
      listActive: async () => [currentWorkspace],
      get: async (workspaceId: string) =>
        workspaceId === currentWorkspace.workspaceId ? currentWorkspace : null,
      subscribeToMutations: (listener: (mutation: WorkspaceMutation) => Promise<void> | void) => {
        mutationListener = listener;
        return unsubscribe;
      },
      subscribeBeforePublish: (listener: (workspaceId: string) => Promise<void> | void) => {
        beforePublishListener = listener;
        return vi.fn();
      },
      isPublicationDeferred: () => false,
      isBroadcastDeferred: () => false,
    });
    void beforePublishListener;
    const session = createSession({
      messages,
      workspaceRegistry,
      projects: [createProject("project-1")],
    });

    await session.handleMessage({
      type: "fetch_workspaces_request",
      requestId: "workspaces-subscribe",
      subscribe: {},
    });
    const bootstrap = responseOf(messages, "fetch_workspaces_response");
    expect(bootstrap.payload.subscriptionId).toEqual(expect.any(String));
    expect(bootstrap.payload.entries.map((entry) => entry.id)).toEqual(["workspace-a"]);

    messages.length = 0;
    const updated = {
      ...createWorkspace("workspace-a", "project-1", "2026-12-05T00:00:00.000Z"),
      title: "Renamed workspace",
    };
    currentWorkspace = updated;
    await mutationListener({
      kind: "upsert",
      workspaceId: updated.workspaceId,
      workspace: updated,
    });

    expect(messages).toContainEqual(
      expect.objectContaining({
        type: "workspace_update",
        payload: expect.objectContaining({
          kind: "upsert",
          workspace: expect.objectContaining({ id: "workspace-a", name: "Renamed workspace" }),
        }),
      }),
    );
  });

  test("releases registry observation on cleanup and ignores a late mutation", async () => {
    const messages: SessionOutboundMessage[] = [];
    const initial = createWorkspace("workspace-a", "project-1", "2026-12-01T00:00:00.000Z");
    let mutationListener: (mutation: WorkspaceMutation) => Promise<void> | void = () => {
      throw new Error("Workspace mutation listener was not registered");
    };
    let beforePublishListener: ((workspaceId: string) => Promise<void> | void) | undefined;
    const mutationDisposers: Array<ReturnType<typeof vi.fn>> = [];
    const beforePublishDisposers: Array<ReturnType<typeof vi.fn>> = [];
    const workspaceRegistry = createStub<WorkspaceRegistry>({
      listAll: async () => [initial],
      listActive: async () => [initial],
      get: async () => initial,
      subscribeToMutations: (listener: (mutation: WorkspaceMutation) => Promise<void> | void) => {
        mutationListener = listener;
        const disposer = vi.fn();
        mutationDisposers.push(disposer);
        return disposer;
      },
      subscribeBeforePublish: (listener: (workspaceId: string) => Promise<void> | void) => {
        beforePublishListener = listener;
        const disposer = vi.fn();
        beforePublishDisposers.push(disposer);
        return disposer;
      },
      isPublicationDeferred: () => false,
      isBroadcastDeferred: () => false,
    });
    void beforePublishListener;
    const session = createSession({
      messages,
      workspaceRegistry,
      projects: [createProject("project-1")],
    });

    await session.handleMessage({
      type: "fetch_workspaces_request",
      requestId: "workspaces-cleanup",
      subscribe: {},
    });
    await session.cleanup();
    messages.length = 0;

    await mutationListener({
      kind: "upsert",
      workspaceId: initial.workspaceId,
      workspace: createWorkspace("workspace-a", "project-1", "2026-12-06T00:00:00.000Z"),
    });

    expect(mutationDisposers).not.toHaveLength(0);
    expect(beforePublishDisposers).not.toHaveLength(0);
    for (const disposer of mutationDisposers) expect(disposer).toHaveBeenCalledOnce();
    for (const disposer of beforePublishDisposers) expect(disposer).toHaveBeenCalledOnce();
    expect(messages).toEqual([]);
  });

  test("delivers agent stream events only to the requested timeline agents", async () => {
    const messages: SessionOutboundMessage[] = [];
    let agentListener: (event: AgentManagerEvent) => void = () => {
      throw new Error("Agent event listener was not registered");
    };
    const session = createSession({
      messages,
      agentManager: {
        subscribe: (listener: (event: AgentManagerEvent) => void) => {
          agentListener = listener;
          return () => {
            agentListener = () => {
              throw new Error("Agent event listener was released");
            };
          };
        },
        getAgent: () => null,
      },
    });

    await session.handleMessage({
      type: "agent.timeline.set_subscription.request",
      requestId: "timeline-subscribe",
      agentIds: ["agent-1"],
    });
    messages.length = 0;

    agentListener({
      type: "agent_stream",
      agentId: "agent-2",
      event: { type: "thread_started", provider: "codex", sessionId: "session-2" },
      seq: 1,
      epoch: "epoch-1",
    });
    agentListener({
      type: "agent_stream",
      agentId: "agent-1",
      event: { type: "thread_started", provider: "codex", sessionId: "session-1" },
      seq: 2,
      epoch: "epoch-1",
    });

    expect(messages.filter((message) => message.type === "agent_stream")).toEqual([
      expect.objectContaining({
        type: "agent_stream",
        payload: expect.objectContaining({ agentId: "agent-1", seq: 2, epoch: "epoch-1" }),
      }),
    ]);
  });
});
