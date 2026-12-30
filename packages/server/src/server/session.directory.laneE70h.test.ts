import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pino from "pino";
import { FileObserver } from "./file-explorer/observer.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import { ProjectIconStore } from "../utils/project-custom-icon.js";
import { afterEach, describe, expect, test } from "vitest";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import { Session, type SessionOptions } from "./session.js";
import type { SessionOutboundMessage } from "./messages.js";

import { createStub } from "./test-utils/class-mocks.js";
import type { ProjectRegistry, WorkspaceRegistry } from "./workspace-registry.js";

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
import { createTempDirSync, removeTempDirSync } from "../test-utils/temp-dir.js";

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
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.cleanup()));
  for (const directory of tempDirs.splice(0)) removeTempDirSync(directory);
});

function createSessionFixture() {
  const messages: SessionOutboundMessage[] = [];
  const session = new Session({
    clientId: "lane-e70h-directory",
    clientName: "Lane E70h directory",
    clientType: "browser",
    permissions: OWNER_PERMISSIONS,
    onMessage: (message) => messages.push(message),
    logger: pino({ level: "silent" }),
    downloadTokenStore: asDownloadTokenStore(),
    pushNotifications: asPushNotifications(),
    paseoHome: "/tmp/paseo-lane-e70h-directory",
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
    projectIconStore: new ProjectIconStore({ paseoHome: "/tmp/paseo-lane-e70h-directory" }),
    workspaceRuntimeStore: createWorkspaceRuntimeStore(),
    projectRegistry: createStub<ProjectRegistry>({
      list: async () => [],
      subscribeToMutations: () => () => {},
    }),
    workspaceRegistry: createStub<WorkspaceRegistry>({
      listAll: async () => [],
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

describe("Session lane E70h directory routing", () => {
  test("returns ranked file entries from an isolated workspace root", async () => {
    const root = createTempDirSync("lane-e70h-directory-");
    tempDirs.push(root);
    mkdirSync(join(root, "nested"));
    writeFileSync(join(root, "alpha.txt"), "alpha");
    writeFileSync(join(root, "nested", "beta.ts"), "beta");
    const fixture = createSessionFixture();

    await fixture.session.handleMessage({
      type: "directory_suggestions_request",
      cwd: root,
      query: "beta",
      includeFiles: true,
      includeDirectories: false,
      limit: 10,
      requestId: "directory-beta",
    });

    expect(fixture.messages).toEqual([
      {
        type: "directory_suggestions_response",
        payload: {
          directories: [],
          entries: [{ path: "nested/beta.ts", kind: "file" }],
          error: null,
          requestId: "directory-beta",
        },
      },
    ]);
  });

  test("returns an empty result for a missing isolated root without leaking an error", async () => {
    const root = join(createTempDirSync("lane-e70h-directory-missing-"), "does-not-exist");
    const fixture = createSessionFixture();

    await fixture.session.handleMessage({
      type: "directory_suggestions_request",
      cwd: root,
      query: "anything",
      includeFiles: true,
      includeDirectories: true,
      requestId: "directory-missing",
    });

    expect(fixture.messages).toEqual([
      {
        type: "directory_suggestions_response",
        payload: { directories: [], entries: [], error: null, requestId: "directory-missing" },
      },
    ]);
  });
});
