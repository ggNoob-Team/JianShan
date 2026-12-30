import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";
import { BrowserToolsBroker } from "./browser-tools/broker.js";
import { CLIENT_CAPS } from "@getpaseo/protocol/client-capabilities";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import { Session, type SessionOptions } from "./session.js";
import type { SessionOutboundMessage } from "./messages.js";
import { join } from "node:path";
import { createTempDirSync } from "../test-utils/temp-dir.js";
import { createTestProjectConfigStore } from "../test-utils/project-config-store.js";
import { ProjectIconStore } from "../utils/project-custom-icon.js";
import { AgentStorage } from "./agent/agent-storage.js";
import { FileObserver } from "./file-explorer/observer.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import { createStub } from "./test-utils/class-mocks.js";
import { FileBackedProjectRegistry, FileBackedWorkspaceRegistry } from "./workspace-registry.js";

const sessions: Session[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.cleanup()));
});

function createSessionFixture(
  options: {
    permissions?: Parameters<Session["setPermissions"]>[0];
    browserToolsBroker?: BrowserToolsBroker;
    sourceRouting?: boolean;
  } = {},
) {
  const messages: SessionOutboundMessage[] = [];
  const targeted: Array<{ source: object; message: SessionOutboundMessage }> = [];
  const paseoHome = createTempDirSync("session-e70e-");
  const logger = pino({ level: "silent" });
  const session = new Session({
    clientId: "lane-e70e-client",
    clientName: "Lane E70e",
    clientType: "browser",
    permissions: options.permissions ?? OWNER_PERMISSIONS,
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
    browserToolsBroker: options.browserToolsBroker,
  });
  sessions.push(session);
  return { messages, session, targeted };
}

describe("Session lane E70e routing and permission lifetimes", () => {
  test("routes a browser automation response back to the registered host and revokes the host on permission loss", async () => {
    const broker = new BrowserToolsBroker({
      defaultTimeoutMs: 1_000,
      createRequestId: () => "browser-generated",
    });
    const fixture = createSessionFixture({ browserToolsBroker: broker, sourceRouting: true });
    const source = {};
    fixture.session.updateClientCapabilities({ [CLIENT_CAPS.ownedSubscriptions]: true }, source);

    await fixture.session.handleMessage(
      {
        type: "browser.host.register.request",
        requestId: "browser-host-register",
        hostKind: "lane-e-browser",
        label: "Offline browser",
        supportedCommands: ["list_tabs"],
      },
      source,
    );
    const registration = fixture.targeted.at(-1);
    if (!registration || registration.message.type !== "browser.host.register.response")
      throw new Error("Missing browser host registration response");
    const subscriptionId = registration.message.payload.subscriptionId;

    const hosts = broker.listBrowserHosts();
    expect(hosts).toEqual([
      {
        browserHostId: expect.stringMatching(/^[a-f0-9]{64}$/),
        label: "Offline browser",
        canOpenTabs: false,
      },
    ]);
    fixture.targeted.length = 0;
    const execution = broker.execute({
      requestId: "browser-execute",
      command: { command: "list_tabs", args: {} },
    });
    expect(fixture.targeted).toEqual([
      {
        source,
        message: {
          type: "browser.automation.execute.request",
          subscriptionId,
          requestId: "browser-execute",
          command: { command: "list_tabs", args: {} },
        },
      },
    ]);
    expect(fixture.messages).toEqual([]);

    await fixture.session.handleMessage(
      {
        type: "browser.automation.execute.response",
        payload: {
          requestId: "browser-execute",
          ok: true,
          result: {
            command: "list_tabs",
            tabs: [
              {
                browserId: "11111111-1111-4111-8111-111111111111",
                url: "https://example.test/",
                title: "Offline tab",
                isActive: true,
                isLoading: false,
              },
            ],
          },
        },
      },
      source,
    );

    await expect(execution).resolves.toEqual({
      requestId: "browser-execute",
      ok: true,
      result: {
        command: "list_tabs",
        tabs: [
          {
            browserHost: hosts[0],
            browserId: "11111111-1111-4111-8111-111111111111",
            url: "https://example.test/",
            title: "Offline tab",
            isActive: true,
            isLoading: false,
          },
        ],
      },
    });
    expect(broker.getPendingRequestCount()).toBe(0);
    expect(broker.getRegisteredClientCount()).toBe(1);

    fixture.session.setPermissions(["daemon.read"]);
    await Promise.resolve();
    expect(broker.getRegisteredClientCount()).toBe(0);
  });

  test("returns an access-denied RPC error without entering a write handler", async () => {
    const fixture = createSessionFixture({ permissions: ["daemon.read"] });

    await fixture.session.handleMessage({
      type: "workspace.title.set.request",
      requestId: "title-denied",
      workspaceId: "workspace-lane-e",
      title: "Should not write",
    });

    expect(fixture.messages).toEqual([
      {
        type: "rpc_error",
        payload: {
          requestId: "title-denied",
          requestType: "workspace.title.set.request",
          error: "Session is not authorized for workspace.title.set.request",
          code: "access_denied",
        },
      },
    ]);
  });
});
