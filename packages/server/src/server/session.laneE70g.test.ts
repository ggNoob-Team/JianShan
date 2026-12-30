import { homedir } from "node:os";
import { join } from "node:path";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import { Session, type SessionOptions } from "./session.js";
import type { SessionOutboundMessage } from "./messages.js";
import { createTempDirSync } from "../test-utils/temp-dir.js";
import { createTestProjectConfigStore } from "../test-utils/project-config-store.js";
import { ProjectIconStore } from "../utils/project-custom-icon.js";
import { AgentStorage, type StoredAgentRecord } from "./agent/agent-storage.js";
import type { AgentManager, ManagedAgent } from "./agent/agent-manager.js";
import type {
  AgentSession,
  AgentSessionConfig,
  AgentSlashCommand,
} from "./agent/agent-sdk-types.js";
import { FileObserver } from "./file-explorer/observer.js";
import { NoteService } from "./notes/note-service.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import { createStub } from "./test-utils/class-mocks.js";
import { FileBackedProjectRegistry, FileBackedWorkspaceRegistry } from "./workspace-registry.js";

const sessions: Session[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.cleanup()));
});

const agentId = "11111111-1111-4111-8111-111111111111";

function idleAgent(
  cwd: string,
  listCommands: NonNullable<AgentSession["listCommands"]>,
): ManagedAgent {
  const capabilities = {
    supportsStreaming: false,
    supportsSessionPersistence: false,
    supportsDynamicModes: false,
    supportsMcpServers: false,
    supportsReasoningStream: false,
    supportsToolInvocations: false,
  };
  const session = createStub<AgentSession>({
    id: "offline-session",
    provider: "codex",
    capabilities,
    listCommands,
  } satisfies Partial<AgentSession>);
  return {
    id: agentId,
    provider: session.provider,
    session,
    capabilities,
    cwd,
    config: { provider: session.provider, cwd },
    createdAt: new Date("2026-12-28T00:00:00Z"),
    updatedAt: new Date("2026-12-28T00:00:00Z"),
    lifecycle: "idle",
    availableModes: [],
    currentModeId: null,
    pendingPermissions: new Map(),
    bufferedPermissionResolutions: new Map(),
    inFlightPermissionResponses: new Set(),
    policyAnsweredPermissions: new Set(),
    pendingTurnClaim: null,
    persistence: null,
    lastUserMessageAt: null,
    activeTurnId: null,
    activeTurnStartedAt: null,
    activeForegroundTurnId: null,
    attention: { requiresAttention: false },
    foregroundTurnWaiters: new Set(),
    finalizedForegroundTurnIds: new Set(),
    unsubscribeSession: null,
    labels: {},
    metadata: {},
  };
}

function createSessionFixture(
  options: {
    listCommands?: NonNullable<AgentSession["listCommands"]>;
    listDraftCommands?: AgentManager["listDraftCommands"];
    renew?: SessionOptions["pushNotifications"]["renew"];
    onMessageToSource?: SessionOptions["onMessageToSource"];
    notes?: boolean;
    routing?: Pick<
      AgentManager,
      "getProviderAvailability" | "createAgent" | "runAgent" | "closeAgent" | "deleteAgentState"
    >;
  } = {},
) {
  const messages: SessionOutboundMessage[] = [];
  const paseoHome = createTempDirSync("session-e70g-");
  const logger = pino({ level: "silent" });
  const agentStorage = new AgentStorage(join(paseoHome, "agents"), logger);
  const projectRegistry = new FileBackedProjectRegistry(join(paseoHome, "projects.json"), logger);
  const liveAgent = options.listCommands ? idleAgent(paseoHome, options.listCommands) : null;
  const manager = createStub<AgentManager>({
    subscribe: () => () => {},
    getAgent: (id) => (id === agentId ? liveAgent : null),
    listAgents: () => (liveAgent ? [liveAgent] : []),
    effectiveOptionsFor: (_provider, own) => own ?? {},
    getAgentBackgroundWorkSummary: () => undefined,
    getAgentWaitingOn: () => 0,
    getAgentLocalWaitingOn: () => 0,
    ...options.routing,
    waitForAgentClose: async () => {},
    listDraftCommands:
      options.listDraftCommands ??
      (async () => {
        throw new Error("Unexpected draft command request");
      }),
  } satisfies Partial<AgentManager>);
  const providerSnapshotManager: SessionOptions["providerSnapshotManager"] = createStub<
    SessionOptions["providerSnapshotManager"]
  >({
    on: () => providerSnapshotManager,
    off: () => providerSnapshotManager,
    listRegisteredProviderIds: () => ["codex", "claude"],
    listProviders: async () => [
      { provider: "claude", enabled: true, status: "unavailable" },
      {
        provider: "codex",
        enabled: true,
        status: "ready",
        models: [{ provider: "codex", id: "local", label: "Local" }],
      },
    ],
  } satisfies Partial<SessionOptions["providerSnapshotManager"]>);
  const session = new Session({
    clientId: "lane-e70g-session",
    clientName: "Lane E70g",
    clientType: "browser",
    permissions: OWNER_PERMISSIONS,
    onMessage: (message) => messages.push(message),
    onMessageToSource: options.onMessageToSource,
    logger,
    paseoHome,
    downloadTokenStore: createStub<SessionOptions["downloadTokenStore"]>({}),
    pushNotifications: createStub<SessionOptions["pushNotifications"]>({
      renew: options.renew,
    } satisfies Partial<SessionOptions["pushNotifications"]>),
    agentManager: manager,
    agentStorage,
    messageReceipts: createStub<SessionOptions["messageReceipts"]>({}),
    agentMessages: createStub<SessionOptions["agentMessages"]>({
      onChange: () => () => {},
    } satisfies Pick<SessionOptions["agentMessages"], "onChange">),
    creationService: createStub<SessionOptions["creationService"]>({}),
    projectRegistry,
    noteService: options.notes ? new NoteService({ paseoHome, projectRegistry }) : undefined,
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
    daemonConfigStore: createStub<SessionOptions["daemonConfigStore"]>({
      get: () => MutableDaemonConfigSchema.parse({ mcp: { injectIntoAgents: false } }),
    } satisfies Pick<SessionOptions["daemonConfigStore"], "get">),
    providerSnapshotManager,
    stt: null,
    tts: null,
    terminalManager: null,
  });
  sessions.push(session);
  return { messages, session, agentStorage, paseoHome };
}

describe("Session lane E70g deep request paths", () => {
  test("lists slash commands from an agent session and preserves the request identity", async () => {
    const slashCommands: AgentSlashCommand[] = [
      { name: "review", description: "Review changes", argumentHint: "[path]", kind: "command" },
      { name: "ship", description: "Ship the branch", argumentHint: "", kind: "skill" },
    ];
    const fixture = createSessionFixture({
      listCommands: async () => [
        ...slashCommands,
        { ...slashCommands[0], description: "Duplicate" },
      ],
    });

    await fixture.session.handleMessage({
      type: "list_commands_request",
      agentId,
      requestId: "commands-live",
    });

    expect(fixture.messages).toEqual([
      {
        type: "list_commands_response",
        payload: { agentId, commands: slashCommands, error: null, requestId: "commands-live" },
      },
    ]);
  });

  test("lists slash commands from a draft provider config without loading an agent", async () => {
    const calls: AgentSessionConfig[] = [];
    const fixture = createSessionFixture({
      listDraftCommands: async (config) => {
        calls.push(config);
        return [{ name: "draft", description: "Draft command", argumentHint: "", kind: "command" }];
      },
    });

    await fixture.session.handleMessage({
      type: "list_commands_request",
      agentId: "draft-agent",
      requestId: "commands-draft",
      draftConfig: { provider: "codex", cwd: "~/project", model: "gpt-test" },
    });

    expect(calls).toEqual([
      { provider: "codex", cwd: join(homedir(), "project"), model: "gpt-test" },
    ]);
    expect(fixture.messages).toEqual([
      {
        type: "list_commands_response",
        payload: {
          agentId: "draft-agent",
          commands: [
            { name: "draft", description: "Draft command", argumentHint: "", kind: "command" },
          ],
          error: null,
          requestId: "commands-draft",
        },
      },
    ]);
  });

  test("returns explicit not-found and provider failure command responses", async () => {
    const missing = createSessionFixture();
    await missing.session.handleMessage({
      type: "list_commands_request",
      agentId: "missing-agent",
      requestId: "commands-missing",
    });
    expect(missing.messages).toEqual([
      {
        type: "list_commands_response",
        payload: {
          agentId: "missing-agent",
          commands: [],
          error: "Agent not found: missing-agent",
          requestId: "commands-missing",
        },
      },
    ]);

    const failed = createSessionFixture({
      listCommands: async () => {
        throw new Error("command catalog unavailable");
      },
    });
    await failed.session.handleMessage({
      type: "list_commands_request",
      agentId,
      requestId: "commands-error",
    });
    expect(failed.messages).toEqual([
      {
        type: "list_commands_response",
        payload: {
          agentId,
          commands: [],
          error: "command catalog unavailable",
          requestId: "commands-error",
        },
      },
    ]);
  });

  test("heartbeat renews the registered push token and stores focused terminal activity", async () => {
    const renewed: string[] = [];
    const fixture = createSessionFixture({
      renew: (token) => {
        renewed.push(token);
      },
    });
    const source = {};
    fixture.session.updateClientCapabilities(null, source);

    await fixture.session.handleMessage(
      { type: "register_push_token", token: "push-lane-e70g" },
      source,
    );
    await fixture.session.handleMessage(
      {
        type: "client_heartbeat",
        deviceType: "web",
        focusedAgentId: "agent-focused",
        focusedTerminalId: " terminal-7 ",
        lastActivityAt: "2026-12-28T10:00:00.000Z",
        appVisible: false,
      },
      source,
    );

    expect(renewed).toEqual(["push-lane-e70g", "push-lane-e70g"]);
    expect(fixture.session.getClientActivity(source)).toEqual({
      deviceType: "web",
      focusedAgentId: "agent-focused",
      focusedTerminalId: "terminal-7",
      lastActivityAt: new Date("2026-12-28T10:00:00.000Z"),
      appVisible: false,
      appVisibilityChangedAt: new Date("2026-12-28T10:00:00.000Z"),
    });
  });
});

const childId = "22222222-2222-4222-8222-222222222222";
const routerId = "33333333-3333-4333-8333-333333333333";

async function routingFixture() {
  const lifecycle: string[] = [];
  const prompts: string[] = [];
  const created: AgentSessionConfig[] = [];
  const clients = new Map<object, SessionOutboundMessage[]>();
  const fixture = createSessionFixture({
    onMessageToSource(source, message) {
      const inbox = clients.get(source);
      if (!inbox) throw new Error("Unexpected route recipient");
      inbox.push(message);
    },
    routing: {
      async getProviderAvailability(provider) {
        return provider === "codex"
          ? { provider, available: true, error: null }
          : { provider, available: false, error: "offline" };
      },
      async createAgent(config, _id, settings) {
        created.push(config);
        lifecycle.push(`create:${config.provider}:${settings.persistSession}`);
        return { ...idleAgent(config.cwd, async () => []), id: routerId, config, internal: true };
      },
      async runAgent(id, input) {
        if (typeof input !== "string") throw new Error("Expected a routing prompt");
        prompts.push(input);
        lifecycle.push(`run:${id}`);
        return {
          sessionId: "offline-session",
          timeline: [],
          finalText:
            prompts.length === 1
              ? "invalid json"
              : JSON.stringify({
                  action: "existing",
                  agentIds: [childId, agentId],
                  confidence: "high",
                  reason: "recent",
                  explanation: "  Same editor work.  ",
                }),
        };
      },
      async closeAgent(id) {
        lifecycle.push(`close:${id}`);
      },
      async deleteAgentState(id) {
        lifecycle.push(`delete:${id}`);
      },
    },
  });
  const cwd = fixture.paseoHome;
  const record: StoredAgentRecord = {
    id: agentId,
    title: "Editor",
    cwd,
    provider: "codex",
    labels: {},
    metadata: {},
    lastStatus: "closed",
    archivedAt: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:01:00.000Z",
  };
  await fixture.agentStorage.upsert(record);
  await fixture.agentStorage.upsert({
    ...record,
    id: childId,
    title: "Nested search",
    labels: { [PARENT_AGENT_ID_LABEL]: agentId },
  });
  const connect = () => {
    const source = {};
    const inbox: SessionOutboundMessage[] = [];
    clients.set(source, inbox);
    fixture.session.updateClientCapabilities(null, source);
    return { source, inbox };
  };
  const editor = {
    agentId,
    title: "Editor",
    projectName: "Studio",
    workspaceName: "Main",
    cwd,
    recentContext: ["Editor tab layout"],
  };
  const child = {
    ...editor,
    agentId: childId,
    title: "Nested search",
    recentContext: ["Nested results"],
  };
  return { ...fixture, editor, child, created, prompts, lifecycle, connect };
}

describe("quick input after reconnect", () => {
  test("routes against durable top-level sessions, retries malformed output and releases the transient router", async () => {
    const { session, messages, editor, child, connect, prompts, created, lifecycle } =
      await routingFixture();
    const sender = connect();
    const observer = connect();
    const requestId = "route-editor";
    await session.handleMessage(
      {
        type: "quick_input.route.request",
        requestId,
        query: "Adjust the tab width",
        candidates: [child, editor],
        selection: { provider: "claude", model: "  fast  " },
      },
      sender.source,
    );
    expect(sender.inbox).toEqual([
      {
        type: "quick_input.route.progress",
        payload: { requestId, stage: "preparing", candidateCount: 1, provider: null, model: null },
      },
      {
        type: "quick_input.route.progress",
        payload: {
          requestId,
          stage: "fallback",
          candidateCount: 1,
          provider: "claude",
          model: "fast",
        },
      },
      {
        type: "quick_input.route.progress",
        payload: {
          requestId,
          stage: "thinking",
          candidateCount: 1,
          provider: "codex",
          model: "local",
        },
      },
      {
        type: "quick_input.route.progress",
        payload: {
          requestId,
          stage: "validating",
          candidateCount: 1,
          provider: "codex",
          model: "local",
        },
      },
      {
        type: "quick_input.route.response",
        payload: {
          requestId,
          action: "existing",
          agentIds: [agentId],
          confidence: "high",
          reason: "recent",
          explanation: "Same editor work.",
          error: null,
        },
      },
    ]);
    expect(observer.inbox).toEqual([]);
    expect(messages).toEqual([]);
    expect(created).toEqual([
      {
        provider: "codex",
        model: "local",
        cwd: editor.cwd,
        internal: true,
        title: "Quick input router",
      },
    ]);
    expect(prompts[0]).toContain("Adjust the tab width");
    expect(prompts[0]).toContain(JSON.stringify([editor]));
    expect(prompts[0]).not.toContain("Nested results");
    expect(prompts[1]).toContain("Invalid JSON");
    expect(lifecycle).toEqual([
      "create:codex:false",
      `run:${routerId}`,
      `run:${routerId}`,
      `close:${routerId}`,
      `delete:${routerId}`,
    ]);
  });

  test("keeps concurrent routing failures source-local even with the same request identifier", async () => {
    const { session, messages, editor, child, connect, lifecycle } = await routingFixture();
    const first = connect();
    const second = connect();
    const requestId = "route-1";
    const failure = {
      requestId,
      action: "none",
      agentIds: [],
      confidence: "low",
      reason: "none",
      explanation: null,
      errorCode: "unknown",
      errorProvider: null,
    };
    await Promise.all([
      session.handleMessage(
        { type: "quick_input.route.request", requestId, query: "Find tabs", candidates: [child] },
        first.source,
      ),
      session.handleMessage(
        {
          type: "quick_input.route.request",
          requestId,
          query: "Edit tabs",
          candidates: [{ ...editor, cwd: "  " }],
        },
        second.source,
      ),
    ]);
    expect(first.inbox).toEqual([
      {
        type: "quick_input.route.response",
        payload: { ...failure, error: "No open sessions are available for routing" },
      },
    ]);
    expect(second.inbox).toEqual([
      {
        type: "quick_input.route.progress",
        payload: { requestId, stage: "preparing", candidateCount: 1, provider: null, model: null },
      },
      {
        type: "quick_input.route.response",
        payload: { ...failure, error: "No working directory is available for routing" },
      },
    ]);
    expect(messages).toEqual([]);
    expect(lifecycle).toEqual([]);
    expect(session.getRuntimeMetrics().inflightRequests).toBe(0);
  });
});

describe("per-capture notes across session protocol versions", () => {
  test("an older client sees the edited capture and cannot replace the project body", async () => {
    const { session, messages } = createSessionFixture({ notes: true });
    const projectId = "studio";
    const source = { workspaceId: "main", agentId };
    await session.handleMessage({
      type: "notes.note.create.request",
      requestId: "capture",
      projectId,
      source,
      text: "Use narrow tabs",
      title: "  Layout  ",
      comment: "Keep the icon",
    });
    const capture = messages.shift();
    if (capture?.type !== "notes.note.create.response") throw new Error("Missing capture response");
    const { noteId, createdAt } = capture.payload.note;
    expect(noteId).toMatch(/^note_[\da-f-]{36}$/);
    expect(createdAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    const original = {
      projectId,
      projectName: projectId,
      noteId,
      source,
      title: "Layout",
      text: "Use narrow tabs",
      comment: "Keep the icon",
      createdAt,
      updatedAt: createdAt,
    };
    expect(capture.payload).toEqual({ requestId: "capture", note: original });

    await session.handleMessage({
      type: "notes.note.update.request",
      requestId: "other",
      projectId: "another",
      noteId,
      text: "Wrong project",
    });
    await session.handleMessage({
      type: "notes.project.update.request",
      requestId: "old-editor",
      projectId,
      body: "Replace all notes",
    });
    await session.handleMessage({ type: "notes.list.request", requestId: "after-errors" });
    expect(messages.splice(0)).toEqual([
      { type: "notes.note.update.response", payload: { requestId: "other", note: null } },
      {
        type: "rpc_error",
        payload: {
          requestId: "old-editor",
          requestType: "notes.project.update.request",
          code: "notes_model_changed",
          error: "Update this app: notes are stored one per entry now.",
        },
      },
      { type: "notes.list.response", payload: { requestId: "after-errors", notes: [original] } },
    ]);

    const text = "Use compact editor tabs";
    await session.handleMessage({
      type: "notes.note.update.request",
      requestId: "edit",
      projectId,
      noteId,
      text,
      comment: null,
    });
    const edit = messages.shift();
    if (edit?.type !== "notes.note.update.response" || !edit.payload.note)
      throw new Error("Missing note after update");
    const { updatedAt } = edit.payload.note;
    expect(Date.parse(updatedAt)).toBeGreaterThanOrEqual(Date.parse(createdAt));
    expect(edit.payload).toEqual({
      requestId: "edit",
      note: { ...original, text, comment: null, updatedAt },
    });
    await session.handleMessage({ type: "notes.project.list.request", requestId: "projects" });
    await session.handleMessage({
      type: "notes.project.get.request",
      requestId: "entries",
      projectId,
    });
    await session.handleMessage({
      type: "notes.entry.delete.request",
      requestId: "remove",
      projectId,
      entryId: noteId,
    });
    await session.handleMessage({ type: "notes.list.request", requestId: "cleared" });
    expect(messages).toEqual([
      {
        type: "notes.project.list.response",
        payload: {
          requestId: "projects",
          projects: [
            {
              projectId,
              projectName: projectId,
              entryCount: 1,
              pendingEntryCount: 0,
              hasBody: false,
              lastError: null,
              updatedAt,
            },
          ],
        },
      },
      {
        type: "notes.project.get.response",
        payload: {
          requestId: "entries",
          note: {
            projectId,
            projectName: projectId,
            body: "",
            bodyUpdatedAt: null,
            entries: [
              { entryId: noteId, createdAt, text, comment: null, source, organizedAt: createdAt },
            ],
            lastError: null,
            updatedAt,
          },
        },
      },
      { type: "notes.entry.delete.response", payload: { requestId: "remove", note: null } },
      { type: "notes.list.response", payload: { requestId: "cleared", notes: [] } },
    ]);
  });

  test("legacy captures can be deleted by note id exactly once and leave no empty project", async () => {
    const { session, messages } = createSessionFixture({ notes: true });
    const projectId = "drafts";
    const text = "Keep track of hidden tabs";
    await session.handleMessage({
      type: "notes.entry.append.request",
      requestId: "append",
      projectId,
      text,
    });
    const append = messages.shift();
    if (append?.type !== "notes.entry.append.response") throw new Error("Missing appended entry");
    const { entryId: noteId, createdAt } = append.payload.note.entries[0];
    expect(append.payload.requestId).toBe("append");
    expect(append.payload.note.entries).toEqual([
      {
        entryId: noteId,
        createdAt,
        text,
        source: { workspaceId: null, agentId: null },
        comment: null,
        organizedAt: createdAt,
      },
    ]);
    await session.handleMessage({ type: "notes.list.request", requestId: "read" });
    await session.handleMessage({
      type: "notes.note.delete.request",
      requestId: "remove",
      projectId,
      noteId,
    });
    await session.handleMessage({
      type: "notes.note.delete.request",
      requestId: "again",
      projectId,
      noteId,
    });
    await session.handleMessage({
      type: "notes.project.get.request",
      requestId: "legacy-read",
      projectId,
    });
    expect(messages).toEqual([
      {
        type: "notes.list.response",
        payload: {
          requestId: "read",
          notes: [
            {
              noteId,
              projectId,
              projectName: projectId,
              source: { workspaceId: null, agentId: null },
              title: null,
              text,
              comment: null,
              createdAt,
              updatedAt: createdAt,
            },
          ],
        },
      },
      {
        type: "notes.note.delete.response",
        payload: { requestId: "remove", noteId, deleted: true },
      },
      {
        type: "notes.note.delete.response",
        payload: { requestId: "again", noteId, deleted: false },
      },
      { type: "notes.project.get.response", payload: { requestId: "legacy-read", note: null } },
    ]);
  });

  test("a session without a note service rejects both write formats with correlated errors", async () => {
    const { session, messages } = createSessionFixture();
    await session.handleMessage({
      type: "notes.note.create.request",
      requestId: "new",
      projectId: "studio",
      text: "Tab layout",
    });
    await session.handleMessage({
      type: "notes.entry.append.request",
      requestId: "legacy",
      projectId: "studio",
      text: "Tab layout",
    });
    expect(messages).toEqual([
      {
        type: "rpc_error",
        payload: {
          requestId: "new",
          requestType: "notes.note.create.request",
          code: "notes_unavailable",
          error: "Notes unavailable",
        },
      },
      {
        type: "rpc_error",
        payload: {
          requestId: "legacy",
          requestType: "notes.entry.append.request",
          code: "notes_unavailable",
          error: "Notes unavailable",
        },
      },
    ]);
  });
});
