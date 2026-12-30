import pino from "pino";
import { FileObserver } from "./file-explorer/observer.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import { ProjectIconStore } from "../utils/project-custom-icon.js";
import { afterEach, describe, expect, test } from "vitest";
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
import type { DownloadTokenStore } from "./file-download/token-store.js";
import type { PushNotifications } from "./push/index.js";
import type { ScheduleService } from "./schedule/service.js";
import type { DaemonConfigStore } from "./daemon-config-store.js";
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
    hasStoredHistory: async () => false,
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
    get: () => ({ mcp: { enabled: true, injectIntoAgents: false }, providers: {} }),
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
    createTempDirSync("session-e70i-creation-"),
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
import { createStub } from "./test-utils/class-mocks.js";
import type { ProjectRegistry, WorkspaceRegistry } from "./workspace-registry.js";

const sessions: Session[] = [];
afterEach(async () => Promise.all(sessions.splice(0).map((session) => session.cleanup())));

function createSessionFixture(
  options: {
    agentManager?: Partial<{ [K in keyof SessionOptions["agentManager"]]: unknown }>;
    agentStorage?: Partial<{ [K in keyof SessionOptions["agentStorage"]]: unknown }>;
  } = {},
) {
  const messages: SessionOutboundMessage[] = [];
  const session = new Session({
    clientId: "lane-e70i-agent",
    clientName: "Lane E70i agent",
    clientType: "browser",
    permissions: OWNER_PERMISSIONS,
    onMessage: (message) => messages.push(message),
    logger: pino({ level: "silent" }),
    downloadTokenStore: asDownloadTokenStore(),
    pushNotifications: asPushNotifications(),
    paseoHome: "/tmp/paseo-lane-e70i-agent",
    agentManager: asAgentManager({
      listAgents: () => [],
      listProviderSubagentActivity: () => [],
      subscribe: () => () => {},
      getAgent: () => null,
      unarchiveSnapshot: async () => false,
      ...options.agentManager,
    }),
    agentStorage: asAgentStorage({
      get: async () => null,
      listAll: async () => [],
      ...options.agentStorage,
    }),
    messageReceipts: createStub<SessionOptions["messageReceipts"]>({}),
    agentMessages: createAgentMessageDeliveryStub(),
    creationService: createTestCreationService(),
    workspaceFileObserver: new FileObserver(),
    projectConfigStore: createStub<SessionOptions["projectConfigStore"]>({}),
    projectIconStore: new ProjectIconStore({ paseoHome: "/tmp/paseo-lane-e70i-agent" }),
    workspaceRuntimeStore: createWorkspaceRuntimeStore(),
    projectRegistry: createStub<ProjectRegistry>({
      list: async () => [],
      get: async () => null,
      subscribeToMutations: () => () => {},
    }),
    workspaceRegistry: createStub<WorkspaceRegistry>({
      listAll: async () => [],
      listActive: async () => [],
      get: async () => null,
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
      get: () => ({ mcp: { enabled: true, injectIntoAgents: false }, providers: {} }),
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

describe("Session lane E70i agent lifecycle", () => {
  test("returns null for unknown and empty agent identifiers through fetch_agent RPC", async () => {
    const fixture = createSessionFixture();
    await fixture.session.handleMessage({
      type: "fetch_agent_request",
      agentId: "missing",
      requestId: "fetch-missing",
    });
    await fixture.session.handleMessage({
      type: "fetch_agent_request",
      agentId: "   ",
      requestId: "fetch-empty",
    });

    expect(fixture.messages).toEqual([
      {
        type: "fetch_agent_response",
        payload: { requestId: "fetch-missing", agent: null, project: null, error: null },
      },
      {
        type: "fetch_agent_response",
        payload: {
          requestId: "fetch-empty",
          agent: null,
          project: null,
          error: "Agent identifier cannot be empty",
        },
      },
    ]);
  });

  test("reports refresh failure as a correlated RPC error and recovery activity", async () => {
    const agentId = "11111111-1111-4111-8111-111111111111";
    const fixture = createSessionFixture({
      agentStorage: { get: async () => null },
      agentManager: { getAgent: () => null },
    });

    await fixture.session.handleMessage({
      type: "refresh_agent_request",
      agentId,
      requestId: "refresh-failed",
    });

    expect(fixture.messages).toHaveLength(2);
    expect(fixture.messages[0]).toEqual({
      type: "rpc_error",
      payload: {
        requestId: "refresh-failed",
        requestType: "refresh_agent_request",
        error: `Agent not found: ${agentId}`,
        code: "agent_refresh_failed",
      },
    });
    expect(fixture.messages[1]).toMatchObject({
      type: "activity_log",
      payload: { type: "error", content: `Failed to refresh agent: Agent not found: ${agentId}` },
    });
  });
});
