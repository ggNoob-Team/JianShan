import pino from "pino";
import { afterEach, describe, expect, test, vi } from "vitest";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import { Session, type SessionOptions } from "./session.js";
import type { AgentManagerEvent } from "./agent/agent-manager.js";
import type { SessionOutboundMessage } from "./messages.js";
import { AgentStorage } from "./agent/agent-storage.js";
import { MessageReceipts } from "./message-receipts/index.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import { createStub } from "./test-utils/class-mocks.js";
import { createTestProjectConfigStore } from "../test-utils/project-config-store.js";
import { ProjectIconStore } from "../utils/project-custom-icon.js";
import { FileObserver } from "./file-explorer/observer.js";
import { FileBackedProjectRegistry, FileBackedWorkspaceRegistry } from "./workspace-registry.js";
import { createTempDirSync, removeTempDirSync } from "../test-utils/temp-dir.js";
import { join } from "node:path";

const sessions: Session[] = [];
const homes: string[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.cleanup()));
  for (const home of homes.splice(0).toReversed()) removeTempDirSync(home);
});

function createSessionFixture(permissions = OWNER_PERMISSIONS) {
  const messages: SessionOutboundMessage[] = [];
  const targeted: Array<{ source: object; message: SessionOutboundMessage }> = [];
  const agentListeners: Array<(event: AgentManagerEvent) => void> = [];
  const home = createTempDirSync("session-upstream-as-wave280-");
  homes.push(home);
  const logger = pino({ level: "silent" });
  const agentManager = createStub<SessionOptions["agentManager"]>({
    getAgent: (id: string) => ({ id, internal: false }),
    subscribe: vi.fn((listener: (event: AgentManagerEvent) => void) => {
      agentListeners.push(listener);
      return () => {};
    }),
  });
  const session = new Session({
    clientId: "wave280-client",
    clientName: "Wave 280",
    clientType: "browser",
    permissions,
    onMessage: (message) => messages.push(message),
    onMessageToSource: (source, message) => {
      targeted.push({ source, message });
    },
    logger,
    paseoHome: home,
    downloadTokenStore: createStub<SessionOptions["downloadTokenStore"]>({}),
    pushNotifications: createStub<SessionOptions["pushNotifications"]>({}),
    agentManager,
    agentStorage: new AgentStorage(join(home, "agents"), logger),
    messageReceipts: new MessageReceipts(join(home, "receipts")),
    agentMessages: createStub<SessionOptions["agentMessages"]>({ onChange: () => () => {} }),
    creationService: createStub<SessionOptions["creationService"]>({}),
    projectRegistry: new FileBackedProjectRegistry(join(home, "projects.json"), logger),
    workspaceRegistry: new FileBackedWorkspaceRegistry(join(home, "workspaces.json"), logger),
    projectConfigStore: createTestProjectConfigStore(),
    projectIconStore: new ProjectIconStore({ paseoHome: home }),
    workspaceFileObserver: new FileObserver(),
    workspaceRuntimeStore: createWorkspaceRuntimeStore(),
    scheduleService: createStub<SessionOptions["scheduleService"]>({}),
    checkoutDiffManager: createStub<SessionOptions["checkoutDiffManager"]>({}),
    workspaceGitService: createStub<SessionOptions["workspaceGitService"]>({}),
    workspaceAutoName: createStub<SessionOptions["workspaceAutoName"]>({}),
    daemonConfigStore: createStub<SessionOptions["daemonConfigStore"]>({}),
    providerSnapshotManager: createStub<SessionOptions["providerSnapshotManager"]>({
      on: () => undefined,
      off: () => undefined,
    }),
    stt: null,
    tts: null,
    terminalManager: null,
  });
  sessions.push(session);
  return { session, messages, targeted, agentListeners };
}

function streamEvent(agentId: string, text: string): AgentManagerEvent {
  return {
    type: "agent_stream",
    agentId,
    event: {
      type: "timeline",
      provider: "synthetic",
      item: { type: "assistant_message", messageId: `${agentId}-message`, text },
    },
  };
}

describe("session source routing and capability recovery", () => {
  test("routes selective timeline streams only to the socket that owns the viewed set", async () => {
    const fixture = createSessionFixture();
    const first = {};
    const second = {};
    fixture.session.updateClientCapabilities({ selective_agent_timeline: true }, first);
    fixture.session.updateClientCapabilities({ selective_agent_timeline: true }, second);

    await fixture.session.handleMessage(
      {
        type: "agent.timeline.set_subscription.request",
        agentIds: ["agent-viewed"],
        requestId: "wave280-subscribe",
      },
      first,
    );
    fixture.targeted.length = 0;

    const listener = fixture.agentListeners[0];
    if (!listener) throw new Error("agent subscription listener was not installed");
    listener(streamEvent("agent-viewed", "viewed"));
    listener(streamEvent("agent-other", "other"));

    expect(fixture.targeted).toHaveLength(1);
    expect(fixture.targeted[0]).toMatchObject({ source: first, message: { type: "agent_stream" } });
    expect(fixture.messages).toEqual([]);
  });

  test("removes a source's viewed set when its capability is revoked", async () => {
    const fixture = createSessionFixture();
    const source = {};
    fixture.session.updateClientCapabilities({ selective_agent_timeline: true }, source);
    await fixture.session.handleMessage(
      {
        type: "agent.timeline.set_subscription.request",
        agentIds: ["agent-viewed"],
        requestId: "wave280-revoke",
      },
      source,
    );
    fixture.targeted.length = 0;
    fixture.messages.length = 0;

    fixture.session.updateClientCapabilities(null, source);
    const listener = fixture.agentListeners[0];
    if (!listener) throw new Error("agent subscription listener was not installed");
    listener(streamEvent("agent-viewed", "after revoke"));

    expect(fixture.targeted).toHaveLength(1);
    expect(fixture.targeted[0]).toMatchObject({ source, message: { type: "agent_stream" } });
    expect(fixture.messages).toEqual([]);
  });

  test("recovers the live permission set without reconstructing the session", () => {
    const fixture = createSessionFixture();
    expect(fixture.session.getPermissions()).toEqual(OWNER_PERMISSIONS);
    fixture.session.setPermissions(["daemon.read"]);
    expect(fixture.session.getPermissions()).toEqual(["daemon.read"]);
    fixture.session.setPermissions(OWNER_PERMISSIONS);
    expect(fixture.session.getPermissions()).toEqual(OWNER_PERMISSIONS);
    expect(fixture.messages).toEqual([]);
  });
});
