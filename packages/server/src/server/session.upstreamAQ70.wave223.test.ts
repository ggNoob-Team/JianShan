import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";
import { CLIENT_CAPS } from "@getpaseo/protocol/client-capabilities";

import { OWNER_PERMISSIONS } from "./authorization/index.js";
import { Session, type SessionOptions } from "./session.js";
import type { SessionOutboundMessage } from "./messages.js";
import { createTempDirSync } from "../test-utils/temp-dir.js";
import { createTestProjectConfigStore } from "../test-utils/project-config-store.js";
import { createStub } from "./test-utils/class-mocks.js";
import { AgentStorage } from "./agent/agent-storage.js";
import { FileObserver } from "./file-explorer/observer.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import { FileBackedProjectRegistry, FileBackedWorkspaceRegistry } from "./workspace-registry.js";
import { ProjectIconStore } from "../utils/project-custom-icon.js";
import { join } from "node:path";

const sessions: Session[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.cleanup()));
});

function createSessionFixture(
  options: { permissions?: Parameters<Session["setPermissions"]>[0] } = {},
) {
  const messages: SessionOutboundMessage[] = [];
  const targeted: Array<{ source: object; message: SessionOutboundMessage }> = [];
  const paseoHome = createTempDirSync("session-aq70-wave223-");
  const logger = pino({ level: "silent" });
  const session = new Session({
    clientId: "aq70-session-client",
    clientName: "AQ70 Session",
    clientType: "browser",
    permissions: options.permissions ?? OWNER_PERMISSIONS,
    onMessage: (message) => messages.push(message),
    onMessageToSource: (source: object, message: SessionOutboundMessage) => {
      targeted.push({ source, message });
    },
    logger,
    paseoHome,
    downloadTokenStore: createStub<SessionOptions["downloadTokenStore"]>({}),
    pushNotifications: createStub<SessionOptions["pushNotifications"]>({}),
    agentManager: createStub<SessionOptions["agentManager"]>({}),
    agentStorage: new AgentStorage(join(paseoHome, "agents"), logger),
    messageReceipts: createStub<SessionOptions["messageReceipts"]>({}),
    agentMessages: createStub<SessionOptions["agentMessages"]>({
      onChange: () => () => {},
    } satisfies Pick<SessionOptions["agentMessages"], "onChange">),
    creationService: createStub<SessionOptions["creationService"]>({}),
    projectRegistry: new FileBackedProjectRegistry(join(paseoHome, "projects.json"), logger),
    workspaceRegistry: new FileBackedWorkspaceRegistry(
      join(paseoHome, "workspaces.v2.json"),
      logger,
    ),
    projectConfigStore: createTestProjectConfigStore(),
    projectIconStore: new ProjectIconStore({ paseoHome }),
    workspaceFileObserver: new FileObserver(),
    workspaceRuntimeStore: createWorkspaceRuntimeStore(),
    scheduleService: createStub<SessionOptions["scheduleService"]>({}),
    checkoutDiffManager: createStub<SessionOptions["checkoutDiffManager"]>({}),
    workspaceGitService: createStub<SessionOptions["workspaceGitService"]>({}),
    workspaceAutoName: createStub<SessionOptions["workspaceAutoName"]>({}),
    daemonConfigStore: createStub<SessionOptions["daemonConfigStore"]>({}),
    providerSnapshotManager: createStub<SessionOptions["providerSnapshotManager"]>({}),
    stt: null,
    tts: null,
    terminalManager: null,
  });
  sessions.push(session);
  return { session, messages, targeted };
}

describe("Session upstream AQ70 Wave223", () => {
  test("routes successful ping replies to the requesting source and keeps broadcast empty", async () => {
    const fixture = createSessionFixture();
    const source = {};
    fixture.session.updateClientCapabilities({ [CLIENT_CAPS.ownedSubscriptions]: true }, source);

    await fixture.session.handleMessage(
      { type: "ping", requestId: "ping-aq223", clientSentAt: 42 },
      source,
    );

    expect(fixture.messages).toEqual([]);
    expect(fixture.targeted).toEqual([
      {
        source,
        message: {
          type: "pong",
          payload: {
            requestId: "ping-aq223",
            clientSentAt: 42,
            serverReceivedAt: expect.any(Number),
            serverSentAt: expect.any(Number),
          },
        },
      },
    ]);
  });

  test("returns a permission failure without entering a workspace write handler, then recovers after permission grant", async () => {
    const fixture = createSessionFixture({ permissions: ["daemon.read"] });
    const source = {};
    fixture.session.updateClientCapabilities({ [CLIENT_CAPS.ownedSubscriptions]: true }, source);

    await fixture.session.handleMessage(
      {
        type: "workspace.title.set.request",
        requestId: "title-denied-aq223",
        workspaceId: "workspace-aq223",
        title: "Denied title",
      },
      source,
    );
    expect(fixture.targeted.at(-1)?.message).toEqual({
      type: "rpc_error",
      payload: {
        requestId: "title-denied-aq223",
        requestType: "workspace.title.set.request",
        error: "Session is not authorized for workspace.title.set.request",
        code: "access_denied",
      },
    });

    fixture.session.setPermissions(OWNER_PERMISSIONS);
    await fixture.session.handleMessage(
      {
        type: "workspace.title.set.request",
        requestId: "title-retry-aq223",
        workspaceId: "workspace-aq223",
        title: "Recovered title",
      },
      source,
    );
    expect(fixture.targeted.at(-1)?.message).toEqual({
      type: "workspace.title.set.response",
      payload: {
        requestId: "title-retry-aq223",
        workspaceId: "workspace-aq223",
        title: null,
        accepted: false,
        error: "Workspace not found",
      },
    });
  });

  test("releases an owned event subscription during cleanup and makes cleanup idempotent", async () => {
    const fixture = createSessionFixture();
    const source = {};
    fixture.session.updateClientCapabilities({ [CLIENT_CAPS.ownedSubscriptions]: true }, source);

    await fixture.session.handleMessage(
      {
        type: "session.events.set_subscription.request",
        requestId: "events-aq223",
        events: ["project.update"],
      },
      source,
    );
    const response = fixture.targeted.at(-1)?.message;
    if (response?.type !== "session.events.set_subscription.response") {
      throw new Error("missing event subscription response");
    }
    expect(response.payload.subscriptionId).toEqual(expect.any(String));

    await fixture.session.cleanup();
    await fixture.session.cleanup();
    expect(fixture.targeted).toHaveLength(1);
  });
});
