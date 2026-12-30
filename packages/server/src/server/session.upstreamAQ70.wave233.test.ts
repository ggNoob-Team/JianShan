import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";
import { CLIENT_CAPS } from "@getpaseo/protocol/client-capabilities";

import { OWNER_PERMISSIONS } from "./authorization/index.js";
import { Session, type SessionOptions } from "./session.js";
import type { SessionOutboundMessage } from "./messages.js";
import { createTempDirSync, removeTempDirSync } from "../test-utils/temp-dir.js";
import { createTestProjectConfigStore } from "../test-utils/project-config-store.js";
import { createStub } from "./test-utils/class-mocks.js";
import { AgentStorage } from "./agent/agent-storage.js";
import { FileObserver } from "./file-explorer/observer.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import { ProjectIconStore } from "../utils/project-custom-icon.js";
import {
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
} from "./workspace-registry.js";
import { join } from "node:path";

const sessions: Session[] = [];
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.cleanup()));
  for (const root of roots.splice(0)) removeTempDirSync(root);
});

function project(projectId: string, archivedAt: string | null = null) {
  return createPersistedProjectRecord({
    projectId,
    rootPath: `/offline/${projectId}`,
    kind: "non_git",
    displayName: projectId,
    createdAt: "2026-12-30T00:00:00.000Z",
    updatedAt: "2026-12-30T00:00:00.000Z",
    archivedAt,
  });
}

function workspace(workspaceId: string, projectId: string, archivedAt: string | null = null) {
  return createPersistedWorkspaceRecord({
    workspaceId,
    projectId,
    cwd: `/offline/${workspaceId}`,
    kind: "directory",
    displayName: workspaceId,
    createdAt: "2026-12-30T00:00:00.000Z",
    updatedAt: "2026-12-30T00:00:00.000Z",
    archivedAt,
  });
}

function createSessionFixture(
  options: {
    sourceRouting?: boolean;
    workspaces?: ReturnType<typeof workspace>[];
    listProjects?: () => Promise<ReturnType<typeof project>[]>;
  } = {},
) {
  const messages: SessionOutboundMessage[] = [];
  const targeted: Array<{ source: object; message: SessionOutboundMessage }> = [];
  const root = createTempDirSync("session-aq70-wave233-");
  roots.push(root);
  const logger = pino({ level: "silent" });
  const workspaces = options.workspaces ?? [];
  const session = new Session({
    clientId: "aq70-wave233-client",
    clientName: "AQ70 Wave233",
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
    paseoHome: root,
    downloadTokenStore: createStub<SessionOptions["downloadTokenStore"]>({}),
    pushNotifications: createStub<SessionOptions["pushNotifications"]>({}),
    agentManager: createStub<SessionOptions["agentManager"]>({}),
    agentStorage: new AgentStorage(join(root, "agents"), logger),
    messageReceipts: createStub<SessionOptions["messageReceipts"]>({}),
    agentMessages: createStub<SessionOptions["agentMessages"]>({ onChange: () => () => {} }),
    creationService: createStub<SessionOptions["creationService"]>({}),
    projectRegistry: createStub<SessionOptions["projectRegistry"]>({
      list: options.listProjects ?? (async () => []),
      subscribeToMutations: () => () => {},
    }),
    workspaceRegistry: createStub<SessionOptions["workspaceRegistry"]>({
      listActive: async () => workspaces.filter((record) => record.archivedAt === null),
      listAll: async () => workspaces,
      subscribeToMutations: () => () => {},
    }),
    projectConfigStore: createTestProjectConfigStore(),
    projectIconStore: new ProjectIconStore({ paseoHome: root }),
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

describe("Session upstream AQ70 Wave233", () => {
  test("projects active and archived workspaces through local runtime inspection", async () => {
    const fixture = createSessionFixture({
      workspaces: [
        workspace("workspace-live", "project-live"),
        workspace("workspace-archived", "project-old", "2026-12-29T00:00:00.000Z"),
      ],
    });
    await fixture.session.handleMessage({
      type: "local.runtime.inspect.request",
      requestId: "runtime-233",
    });

    expect(fixture.messages).toEqual([
      {
        type: "local.runtime.inspect.response",
        payload: {
          requestId: "runtime-233",
          runtime: {
            platform: expect.any(String),
            arch: expect.any(String),
            capabilities: [],
            workspaces: [
              {
                workspaceId: "workspace-live",
                cwd: "/offline/workspace-live",
                title: "workspace-live",
              },
            ],
          },
        },
      },
    ]);
  });

  test("returns a project list failure envelope and recovers on the next request", async () => {
    let calls = 0;
    const fixture = createSessionFixture({
      listProjects: async () => {
        calls += 1;
        if (calls === 1) throw new Error("synthetic project registry outage");
        return [project("project-recovered")];
      },
    });

    await fixture.session.handleMessage({
      type: "project.list.request",
      requestId: "projects-fail-233",
    });
    expect(fixture.messages[0]).toEqual({
      type: "rpc_error",
      payload: {
        requestId: "projects-fail-233",
        requestType: "project.list.request",
        error: "synthetic project registry outage",
        code: "project_list_failed",
      },
    });

    await fixture.session.handleMessage({
      type: "project.list.request",
      requestId: "projects-retry-233",
    });
    expect(fixture.messages[1]).toMatchObject({
      type: "project.list.response",
      payload: {
        requestId: "projects-retry-233",
        projects: [{ projectId: "project-recovered" }],
      },
    });
    expect(calls).toBe(2);
  });

  test("scopes project subscription replies to the requesting source and releases them", async () => {
    const fixture = createSessionFixture({ sourceRouting: true });
    const source = {};
    fixture.session.updateClientCapabilities({ [CLIENT_CAPS.ownedSubscriptions]: true }, source);

    await fixture.session.handleMessage(
      {
        type: "session.events.set_subscription.request",
        requestId: "events-233",
        events: ["project.update"],
      },
      source,
    );
    const response = fixture.targeted.at(-1)?.message;
    if (response?.type !== "session.events.set_subscription.response") {
      throw new Error("missing project subscription response");
    }
    const subscriptionId = response.payload.subscriptionId;
    if (!subscriptionId) throw new Error("missing subscription id");
    expect(subscriptionId).toEqual(expect.any(String));
    await fixture.session.emitProjectUpdate({
      kind: "upsert",
      project: project("project-live-233"),
    });
    expect(fixture.targeted.at(-1)).toMatchObject({
      source,
      message: {
        type: "project.update",
        payload: {
          project: { projectId: "project-live-233" },
          subscriptionId,
        },
      },
    });
    await fixture.session.handleMessage(
      {
        type: "subscription.release.request",
        requestId: "events-release-233",
        subscriptionId,
      },
      source,
    );
    expect(fixture.targeted.at(-1)).toMatchObject({
      source,
      message: {
        type: "subscription.release.response",
        payload: { requestId: "events-release-233" },
      },
    });
  });
});
