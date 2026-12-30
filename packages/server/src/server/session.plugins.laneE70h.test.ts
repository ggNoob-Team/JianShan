import pino from "pino";
import { FileObserver } from "./file-explorer/observer.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import { ProjectIconStore } from "../utils/project-custom-icon.js";
import { afterEach, describe, expect, test } from "vitest";
import type { PluginListItem } from "@getpaseo/protocol/messages";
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
import { createTempDirSync } from "../test-utils/temp-dir.js";
import { createStub } from "./test-utils/class-mocks.js";
import type { ProjectRegistry, WorkspaceRegistry } from "./workspace-registry.js";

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
    unarchiveSnapshot: async () => false,
    ...stub,
  });
}

function asAgentStorage(stub: { [K in keyof AgentStorage]?: unknown } = {}): AgentStorage {
  return createStub<AgentStorage>({
    get: async () => null,
    listAll: async () => [],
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
    createTempDirSync("session-plugins-lane-e70h-"),
    pino({ level: "silent" }),
  );
}

function createProviderSnapshotManagerStub(): { manager: ProviderSnapshotManager } {
  return {
    manager: createStub<ProviderSnapshotManager>({
      supportsConfigRequiredProvider: () => false,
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

const plugin: PluginListItem = {
  id: "offline-plugin",
  name: "Offline plugin",
  path: "/tmp/offline-plugin",
  enabled: true,
  status: "running",
};

function createSessionFixture(options: {
  pluginRuntime: NonNullable<SessionOptions["pluginRuntime"]>;
  sourceRouting?: boolean;
}) {
  const messages: SessionOutboundMessage[] = [];
  const targeted: Array<{ source: object; message: SessionOutboundMessage }> = [];
  const session = new Session({
    clientId: "lane-e70h-plugins",
    clientName: "Lane E70h plugins",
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
    paseoHome: "/tmp/paseo-lane-e70h-plugins",
    pluginRuntime: options.pluginRuntime,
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
    projectIconStore: new ProjectIconStore({ paseoHome: "/tmp/paseo-lane-e70h-plugins" }),
    workspaceRuntimeStore: createWorkspaceRuntimeStore(),
    projectRegistry: createStub<ProjectRegistry>({
      list: async () => [],
      get: async () => null,
      subscribeToMutations: () => () => {},
    }),
    workspaceRegistry: createStub<WorkspaceRegistry>({
      listAll: async () => [],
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
      get: () => ({ mcp: { injectIntoAgents: false }, providers: {} }),
      onChange: () => () => {},
    }),
    providerSnapshotManager: createProviderSnapshotManagerStub().manager,
    stt: null,
    tts: null,
    terminalManager: null,
  });
  sessions.push(session);
  return { messages, session, targeted };
}

function createPluginRuntime(
  options: {
    invoke?: (pluginId: string, method: string, input: unknown) => Promise<unknown>;
    onSubscribe?: (listener: (pluginId: string) => void) => () => void;
  } = {},
) {
  const runtime = createStub<NonNullable<SessionOptions["pluginRuntime"]>>({
    listPlugins: async () => [plugin],
    getLogs: (pluginId: string) => [
      {
        sequence: 1,
        timestamp: "2026-12-28T00:00:00.000Z",
        stream: "stdout",
        message: `log:${pluginId}`,
      },
    ],
    catalog: () => [{ id: plugin.id, clientBundle: "offline-bundle" }],
    invokePluginRpc: options.invoke ?? (async () => ({ accepted: true })),
    subscribe: options.onSubscribe ?? (() => () => {}),
  });
  return runtime;
}

describe("Session lane E70h plugin RPC and subscriptions", () => {
  test("routes plugin list, catalog, logs, and invoke RPC through one Session", async () => {
    const fixture = createSessionFixture({ pluginRuntime: createPluginRuntime() });

    await fixture.session.handleMessage({ type: "plugin.list.request", requestId: "plugin-list" });
    await fixture.session.handleMessage({
      type: "plugin.catalog.get.request",
      requestId: "plugin-catalog",
    });
    await fixture.session.handleMessage({
      type: "plugin.logs.get.request",
      pluginId: plugin.id,
      requestId: "plugin-logs",
    });
    await fixture.session.handleMessage({
      type: "plugin.rpc.invoke.request",
      pluginId: plugin.id,
      method: "health.check",
      input: { offline: true },
      requestId: "plugin-rpc",
    });

    expect(fixture.messages).toEqual([
      { type: "plugin.list.response", payload: { requestId: "plugin-list", plugins: [plugin] } },
      {
        type: "plugin.catalog.get.response",
        payload: {
          requestId: "plugin-catalog",
          plugins: [{ id: plugin.id, clientBundle: "offline-bundle" }],
        },
      },
      {
        type: "plugin.logs.get.response",
        payload: {
          requestId: "plugin-logs",
          pluginId: plugin.id,
          entries: [
            {
              sequence: 1,
              timestamp: "2026-12-28T00:00:00.000Z",
              stream: "stdout",
              message: `log:${plugin.id}`,
            },
          ],
        },
      },
      {
        type: "plugin.rpc.invoke.response",
        payload: { requestId: "plugin-rpc", output: { accepted: true } },
      },
    ]);
  });

  test("delivers plugin catalog changes and cleans the listener after release", async () => {
    let listener: ((pluginId: string) => void) | undefined;
    const runtime = createPluginRuntime({
      onSubscribe: (next) => {
        listener = next;
        return () => {};
      },
    });
    const fixture = createSessionFixture({ pluginRuntime: runtime, sourceRouting: true });
    const source = {};
    fixture.session.updateClientCapabilities({ owned_subscriptions: true }, source);

    await fixture.session.handleMessage(
      {
        type: "session.events.set_subscription.request",
        requestId: "plugin-events",
        events: ["status.plugin_catalog_changed"],
      },
      source,
    );
    const eventResponse = fixture.targeted.find(
      ({ message }) => message.type === "session.events.set_subscription.response",
    );
    if (!eventResponse || eventResponse.message.type !== "session.events.set_subscription.response")
      throw new Error("Missing event subscription response");
    expect(eventResponse).toEqual({
      source,
      message: {
        type: "session.events.set_subscription.response",
        payload: { requestId: "plugin-events", subscriptionId: expect.any(String) },
      },
    });
    const subscriptionId = eventResponse.message.payload.subscriptionId;
    if (!subscriptionId) throw new Error("Missing plugin event subscription ID");

    fixture.targeted.length = 0;
    if (!listener) throw new Error("Plugin catalog listener was not registered");
    listener(plugin.id);
    expect(fixture.targeted).toEqual([
      {
        source,
        message: {
          type: "status",
          payload: { status: "plugin_catalog_changed", pluginId: plugin.id, subscriptionId },
        },
      },
    ]);

    await fixture.session.handleMessage(
      { type: "subscription.release.request", requestId: "plugin-release", subscriptionId },
      source,
    );
    expect(fixture.session.wantsSourceEvent(source, "status.plugin_catalog_changed")).toBe(false);
    fixture.targeted.length = 0;
    listener(plugin.id);
    expect(fixture.targeted).toEqual([]);
  });
});
