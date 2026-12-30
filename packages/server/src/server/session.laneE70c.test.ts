import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";
import { CLIENT_CAPS } from "@getpaseo/protocol/client-capabilities";
import type { WorkspaceSetupSnapshot } from "@getpaseo/protocol/messages";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import { Session, type SessionOptions } from "./session.js";
import { WorkspaceSetupObservation } from "./workspace-setup-observation.js";
import type { SessionOutboundMessage } from "./messages.js";
import { join } from "node:path";
import { createTempDirSync } from "../test-utils/temp-dir.js";
import { createTestProjectConfigStore } from "../test-utils/project-config-store.js";
import { ProjectIconStore } from "../utils/project-custom-icon.js";
import { AgentStorage } from "./agent/agent-storage.js";
import { CreationService } from "./creation/index.js";
import { FileObserver } from "./file-explorer/observer.js";
import { MessageReceipts } from "./message-receipts/index.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import { createStub } from "./test-utils/class-mocks.js";
import {
  createPersistedWorkspaceRecord,
  type PersistedWorkspaceRecord,
  FileBackedProjectRegistry,
  type WorkspaceRegistry,
} from "./workspace-registry.js";

const sessions: Session[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.cleanup()));
});

function createWorkspace(workspaceId: string): PersistedWorkspaceRecord {
  return createPersistedWorkspaceRecord({
    workspaceId,
    projectId: "project-lane-e",
    cwd: `/tmp/${workspaceId}`,
    kind: "directory",
    displayName: workspaceId,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  });
}

interface SessionFixtureOptions {
  workspace?: PersistedWorkspaceRecord | null;
  workspaceSetupObservation?: WorkspaceSetupObservation;
  pushNotifications?: SessionOptions["pushNotifications"];
  sourceRouting?: boolean;
}

function createSessionFixture(options: SessionFixtureOptions = {}) {
  const messages: SessionOutboundMessage[] = [];
  const targeted: Array<{ source: object; message: SessionOutboundMessage }> = [];
  const paseoHome = createTempDirSync("session-e70c-");
  const logger = pino({ level: "silent" });
  const workspace = options.workspace;
  const workspaceRegistry = createStub<WorkspaceRegistry>({
    listAll: async () => (workspace ? [workspace] : []),
    listActive: async () => (workspace && !workspace.archivedAt ? [workspace] : []),
    get: async (id) => (workspace?.workspaceId === id ? workspace : null),
    subscribeToMutations: () => () => {},
    subscribeBeforePublish: () => () => {},
  } satisfies Partial<WorkspaceRegistry>);
  const session = new Session({
    clientId: "lane-e-session-client",
    clientName: "Lane E test client",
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
    logger,
    paseoHome,
    downloadTokenStore: createStub<SessionOptions["downloadTokenStore"]>({}),
    pushNotifications:
      options.pushNotifications ?? createStub<SessionOptions["pushNotifications"]>({}),
    agentManager: createStub<SessionOptions["agentManager"]>({}),
    agentStorage: new AgentStorage(join(paseoHome, "agents"), logger),
    messageReceipts: new MessageReceipts(join(paseoHome, "receipts")),
    agentMessages: createStub<SessionOptions["agentMessages"]>({
      onChange: () => () => {},
    } satisfies Pick<SessionOptions["agentMessages"], "onChange">),
    creationService: new CreationService(join(paseoHome, "creations"), logger),
    projectRegistry: new FileBackedProjectRegistry(join(paseoHome, "projects.json"), logger),
    projectConfigStore: createTestProjectConfigStore(),
    projectIconStore: new ProjectIconStore({ paseoHome }),
    workspaceFileObserver: new FileObserver(),
    workspaceRuntimeStore: createWorkspaceRuntimeStore(),
    workspaceRegistry,
    scheduleService: createStub<SessionOptions["scheduleService"]>({}),
    checkoutDiffManager: createStub<SessionOptions["checkoutDiffManager"]>({}),
    workspaceGitService: createStub<SessionOptions["workspaceGitService"]>({}),
    workspaceAutoName: createStub<SessionOptions["workspaceAutoName"]>({}),
    daemonConfigStore: createStub<SessionOptions["daemonConfigStore"]>({}),
    providerSnapshotManager: createStub<SessionOptions["providerSnapshotManager"]>({}),
    workspaceSetupObservation: options.workspaceSetupObservation,
    stt: null,
    tts: null,
    terminalManager: null,
  });
  sessions.push(session);
  return { session, messages, targeted };
}

describe("Session lane E RPC behavior", () => {
  test("subscribes to workspace setup progress, routes updates to the source, and releases cleanly", async () => {
    const observation = new WorkspaceSetupObservation();
    const snapshot: WorkspaceSetupSnapshot = {
      status: "running",
      error: null,
      detail: {
        type: "worktree_setup",
        worktreePath: "/tmp/workspace-setup",
        branchName: "lane-e",
        log: "installing",
        commands: [],
      },
    };
    observation.cache("workspace-setup", snapshot);
    const fixture = createSessionFixture({
      workspace: createWorkspace("workspace-setup"),
      workspaceSetupObservation: observation,
      sourceRouting: true,
    });
    const source = {};
    fixture.session.updateClientCapabilities(
      {
        [CLIENT_CAPS.ownedSubscriptions]: true,
        [CLIENT_CAPS.workspaceSetupObservation]: true,
      },
      source,
    );

    await fixture.session.handleMessage(
      {
        type: "workspace.setup.subscribe.request",
        workspaceId: "workspace-setup",
        requestId: "setup-subscribe",
      },
      source,
    );

    expect(fixture.messages).toEqual([]);
    expect(fixture.targeted).toHaveLength(1);
    const response = fixture.targeted[0];
    expect(response).toMatchObject({
      source,
      message: {
        type: "workspace.setup.subscribe.response",
        payload: {
          requestId: "setup-subscribe",
          workspaceId: "workspace-setup",
          snapshot,
          subscriptionId: expect.any(String),
        },
      },
    });
    if (response.message.type !== "workspace.setup.subscribe.response")
      throw new Error("Expected workspace setup subscription response");
    const subscriptionId = response.message.payload.subscriptionId;
    if (!subscriptionId) throw new Error("Workspace setup subscription did not return an ID");

    fixture.targeted.length = 0;
    const progressed: WorkspaceSetupSnapshot = {
      ...snapshot,
      status: "completed",
      detail: { ...snapshot.detail, log: "done" },
    };
    observation.publish("workspace-setup", progressed);
    expect(fixture.targeted).toEqual([
      {
        source,
        message: {
          type: "workspace_setup_progress",
          payload: { workspaceId: "workspace-setup", ...progressed, subscriptionId },
        },
      },
    ]);

    fixture.targeted.length = 0;
    await fixture.session.handleMessage(
      { type: "subscription.release.request", requestId: "setup-release", subscriptionId },
      source,
    );
    expect(fixture.targeted).toEqual([
      {
        source,
        message: {
          type: "subscription.release.response",
          payload: { requestId: "setup-release", subscriptionId },
        },
      },
    ]);

    expect(fixture.session.delivery.sourceRegistrationCount(source)).toBe(0);
    fixture.targeted.length = 0;
    observation.publish("workspace-setup", {
      ...progressed,
      detail: { ...progressed.detail, log: "late" },
    });
    expect(fixture.targeted).toEqual([]);
  });

  test("returns a real creation subscription snapshot without retaining an opted-out subscription", async () => {
    const fixture = createSessionFixture({ sourceRouting: true });
    const source = {};
    fixture.session.updateClientCapabilities({ [CLIENT_CAPS.ownedSubscriptions]: true }, source);

    await fixture.session.handleMessage(
      {
        type: "creation.subscribe.request",
        requestId: "creation-read",
        kind: "agent",
        idempotencyKey: "lane-e-missing-creation",
        subscribe: false,
      },
      source,
    );

    expect(fixture.session.delivery.sourceRegistrationCount(source)).toBe(0);
    expect(fixture.targeted).toEqual([
      {
        source,
        message: {
          type: "creation.subscribe.response",
          payload: {
            requestId: "creation-read",
            subscriptionId: undefined,
            snapshot: null,
            error: null,
          },
        },
      },
    ]);
  });

  test("reports browser host registration failure through the request error and activity channels", async () => {
    const fixture = createSessionFixture();

    await fixture.session.handleMessage({
      type: "browser.host.register.request",
      requestId: "browser-host-unavailable",
      hostKind: "lane-e-browser",
      supportedCommands: ["list_tabs"],
    });

    expect(fixture.messages).toHaveLength(2);
    expect(fixture.messages[0]).toEqual({
      type: "rpc_error",
      payload: {
        requestId: "browser-host-unavailable",
        requestType: "browser.host.register.request",
        error: "Request failed: Browser hosting is unavailable",
        code: "handler_error",
      },
    });
    expect(fixture.messages[1]).toMatchObject({
      type: "activity_log",
      payload: {
        type: "error",
        content: "Error: Browser hosting is unavailable",
      },
    });
  });

  test("registers and revokes a push token through the misc RPC dispatcher", async () => {
    const renewed: string[] = [];
    const revoked: string[] = [];
    const fixture = createSessionFixture({
      pushNotifications: {
        renew(token) {
          renewed.push(token);
        },
        async send() {
          throw new Error("Unexpected push delivery");
        },
        revoke: (token: string) => {
          revoked.push(token);
        },
      },
    });

    await fixture.session.handleMessage({ type: "register_push_token", token: "push-lane-e" });
    await fixture.session.handleMessage({
      type: "push.unregister.request",
      requestId: "push-release",
      token: "push-lane-e",
    });

    expect(renewed).toEqual(["push-lane-e"]);
    expect(revoked).toEqual(["push-lane-e"]);
    expect(fixture.messages).toEqual([
      {
        type: "push.unregister.response",
        payload: { requestId: "push-release" },
      },
    ]);
  });
});
