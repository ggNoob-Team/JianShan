import pino from "pino";
import { FileObserver } from "./file-explorer/observer.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import { ProjectIconStore } from "../utils/project-custom-icon.js";
import { afterEach, describe, expect, test } from "vitest";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import type { DaemonConfigStore } from "./daemon-config-store.js";
import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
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

function createSessionFixture() {
  const messages: SessionOutboundMessage[] = [];
  const config: MutableDaemonConfig = {
    relay: { enabled: false },
    mcp: { enabled: true, injectIntoAgents: false },
    browserTools: { enabled: false },
    metadataGeneration: { providers: [] },
    autoArchiveAfterMerge: false,
    enableTerminalAgentHooks: false,
    appendSystemPrompt: "",
    providers: {},
  };
  const patched: unknown[] = [];
  const daemonConfigStore = asDaemonConfigStore({
    get: () => config,
    patch: async (next: Parameters<DaemonConfigStore["patch"]>[0]) => {
      patched.push(typeof next === "function" ? next(config) : next);
      const patch = typeof next === "function" ? next(config) : next;
      return { ...config, ...patch };
    },
    onChange: () => () => {},
  });
  const session = new Session({
    clientId: "lane-e70i-daemon-config",
    clientName: "Lane E70i daemon config",
    clientType: "browser",
    permissions: OWNER_PERMISSIONS,
    onMessage: (message) => messages.push(message),
    logger: pino({ level: "silent" }),
    downloadTokenStore: asDownloadTokenStore(),
    pushNotifications: asPushNotifications(),
    paseoHome: "/tmp/paseo-lane-e70i-daemon-config",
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
    projectIconStore: new ProjectIconStore({ paseoHome: "/tmp/paseo-lane-e70i-daemon-config" }),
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
    workspaceAutoName: createStub<Session["workspaceAutoName"]>({
      scheduleForDirectory: () => {},
      scheduleForWorktree: () => {},
    }),
    daemonConfigStore,
    providerSnapshotManager: createProviderSnapshotManagerStub().manager,
    stt: null,
    tts: null,
    terminalManager: null,
  });
  sessions.push(session);
  return { config, messages, patched, session };
}

describe("Session lane E70i daemon config dispatch", () => {
  test("reads and patches daemon config through the public Session message entry point", async () => {
    const fixture = createSessionFixture();
    const patch = { mcp: { injectIntoAgents: true } };

    await fixture.session.handleMessage({
      type: "get_daemon_config_request",
      requestId: "config-get",
    });
    await fixture.session.handleMessage({
      type: "set_daemon_config_request",
      requestId: "config-set",
      config: patch,
    });

    expect(fixture.patched).toEqual([patch]);
    expect(fixture.messages).toEqual([
      {
        type: "get_daemon_config_response",
        payload: { requestId: "config-get", config: fixture.config },
      },
      {
        type: "set_daemon_config_response",
        payload: { requestId: "config-set", config: { ...fixture.config, ...patch } },
      },
    ]);
  });
});
