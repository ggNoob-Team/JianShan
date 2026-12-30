import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { CLIENT_CAPS } from "@getpaseo/protocol/client-capabilities";
import pino from "pino";
import { expect, onTestFinished, test } from "vitest";
import { createTestProjectConfigStore } from "../test-utils/project-config-store.js";
import { createTempDirSync } from "../test-utils/temp-dir.js";
import { ProjectIconStore } from "../utils/project-custom-icon.js";
import { AgentManager } from "./agent/agent-manager.js";
import type { AgentClient, AgentSessionConfig } from "./agent/agent-sdk-types.js";
import { AgentStorage } from "./agent/agent-storage.js";
import { FakeRewindSession, REWIND_TEST_CAPABILITIES } from "./agent/rewind/test-rewind-session.js";
import { AgentTimeline } from "./agent/timeline/index.js";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import { CreationService } from "./creation/index.js";
import { FileObserver } from "./file-explorer/observer.js";
import { MessageReceipts } from "./message-receipts/index.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "./messages.js";
import { Session, type SessionOptions } from "./session.js";
import { createTestAgentMessages } from "./test-utils/agent-messages.js";
import { createStub } from "./test-utils/class-mocks.js";
import type { WorkspaceGitRuntimeSnapshot, WorkspaceGitService } from "./workspace-git-service.js";
import { FileBackedProjectRegistry, FileBackedWorkspaceRegistry } from "./workspace-registry.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";

const agentId = "82a8623b-d21c-4aec-85d1-ff8b02b2fc01";
const workspaceId = "wks_00000000000000a1";

function barrier() {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { waiting, release };
}

function directorySnapshot(cwd: string): WorkspaceGitRuntimeSnapshot {
  return {
    cwd,
    git: {
      isGit: false,
      repoRoot: null,
      mainRepoRoot: null,
      worktreeRelativeCwd: null,
      currentBranch: null,
      remoteUrl: null,
      isPaseoOwnedWorktree: false,
      isDirty: null,
      baseRef: null,
      defaultBaseRef: null,
      baseRefBranch: null,
      aheadBehind: null,
      upstreamRef: null,
      aheadOfOrigin: null,
      behindOfOrigin: null,
      upstreamState: "none",
      hasRemote: false,
      pullRemote: null,
      pushRemote: null,
      firstPushRemote: null,
      diffStat: null,
    },
    forge: { featuresEnabled: false, authState: "no_remote", pullRequest: null, error: null },
  };
}

interface Boundaries {
  creating?: (config: AgentSessionConfig) => Promise<void>;
  resuming?: () => Promise<void>;
  checkout?: (path: string) => void;
  send?: (source: object, message: SessionOutboundMessage) => void | Promise<void>;
}

// Only the provider and Git are offline. Creation, receipts, registries, manager,
// timeline, delivery and source ownership are the production implementations.
function clientHost(boundaries: Boundaries = {}) {
  const root = createTempDirSync("client-operations-");
  const paseoHome = join(root, "host");
  const cwd = join(root, "editor");
  const logger = pino({ level: "silent" });
  const projectRegistry = new FileBackedProjectRegistry(join(paseoHome, "projects.json"), logger);
  const workspaceRegistry = new FileBackedWorkspaceRegistry(
    join(paseoHome, "workspaces.v2.json"),
    logger,
  );
  const agentStorage = new AgentStorage(join(paseoHome, "agents"), logger);
  const timeline = new AgentTimeline();
  const created: AgentSessionConfig[] = [];
  const resumed: Parameters<AgentClient["resumeSession"]>[] = [];
  const imported: string[] = [];
  const provider = new FakeRewindSession();
  provider.history = [];
  provider.holdTurns = false;
  const client: AgentClient = {
    provider: "claude",
    capabilities: { ...REWIND_TEST_CAPABILITIES, supportsSessionListing: true },
    async isAvailable() {
      return true;
    },
    async fetchCatalog() {
      return { models: [], modes: [] };
    },
    async createSession(config) {
      created.push(config);
      await boundaries.creating?.(config);
      return provider;
    },
    async resumeSession(...args) {
      resumed.push(args);
      await boundaries.resuming?.();
      return provider;
    },
    async listImportableSessions() {
      return [
        {
          providerHandleId: provider.id,
          cwd,
          title: "Imported editor",
          firstPromptPreview: "Improve layout",
          lastPromptPreview: "Check styles",
          lastActivityAt: new Date("2026-11-10T12:30:00.000Z"),
        },
      ];
    },
    async importSession(input, context) {
      imported.push(input.providerHandleId);
      return {
        session: provider,
        config: { ...context.storedConfig, title: "Imported editor", model: "offline" },
        persistence: provider.describePersistence(),
        timeline: provider.history.map((item) => ({ item })),
      };
    },
  };
  const agentManager = new AgentManager({
    logger,
    clients: { claude: client },
    timeline,
    registry: agentStorage,
    idFactory: () => agentId,
    agentStreamCoalesceWindowMs: 0,
  });
  const agentMessages = createTestAgentMessages({ agentManager, agentStorage, logger });
  const projectConfigStore = createTestProjectConfigStore();
  const workspaceFileObserver = new FileObserver();
  const naming: Parameters<SessionOptions["workspaceAutoName"]["scheduleForDirectory"]>[] = [];
  const frames: Array<{ source: object | null; message: SessionOutboundMessage }> = [];
  const session = new Session({
    clientId: "workbench",
    clientName: "Workbench",
    clientType: "browser",
    appVersion: "0.22.4",
    permissions: OWNER_PERMISSIONS,
    logger,
    paseoHome,
    projectRegistry,
    workspaceRegistry,
    agentStorage,
    agentManager,
    agentMessages,
    creationService: new CreationService(join(paseoHome, "creations"), logger),
    messageReceipts: new MessageReceipts(join(paseoHome, "messages")),
    projectConfigStore,
    workspaceFileObserver,
    projectIconStore: new ProjectIconStore({ paseoHome, loadAutomaticIcon: async () => null }),
    workspaceRuntimeStore: createWorkspaceRuntimeStore(),
    workspaceAutoName: createStub<SessionOptions["workspaceAutoName"]>({
      scheduleForDirectory(...args) {
        naming.push(args);
      },
    } satisfies Pick<SessionOptions["workspaceAutoName"], "scheduleForDirectory">),
    workspaceGitService: createStub<WorkspaceGitService>({
      async getCheckout(path) {
        boundaries.checkout?.(path);
        return {
          cwd: path,
          isGit: false,
          currentBranch: null,
          remoteUrl: null,
          worktreeRoot: null,
          isPaseoOwnedWorktree: false,
          mainRepoRoot: null,
        };
      },
      getSnapshot: async (path) => directorySnapshot(path),
      getGitSnapshot: async (path) => directorySnapshot(path),
      registerWorkspace: () => ({ unsubscribe: () => {} }),
      observeForge: () => ({ unsubscribe: () => {} }),
      onSnapshotUpdated: () => ({ unsubscribe: () => {} }),
      onSnapshotInvalidated: () => ({ unsubscribe: () => {} }),
    } satisfies Partial<WorkspaceGitService>),
    providerSnapshotManager: createStub<SessionOptions["providerSnapshotManager"]>({
      listRegisteredProviderIds: () => ["claude"],
      getProviderLabel: () => "Offline Claude",
      resolveCreateConfig: async (input) => ({
        modeId: input.requestedMode,
        providerOptions: input.providerOptions,
      }),
    } satisfies Partial<SessionOptions["providerSnapshotManager"]>),
    downloadTokenStore: createStub<SessionOptions["downloadTokenStore"]>({}),
    pushNotifications: createStub<SessionOptions["pushNotifications"]>({}),
    scheduleService: createStub<SessionOptions["scheduleService"]>({}),
    checkoutDiffManager: createStub<SessionOptions["checkoutDiffManager"]>({}),
    daemonConfigStore: createStub<SessionOptions["daemonConfigStore"]>({}),
    stt: null,
    tts: null,
    terminalManager: null,
    onMessage(message) {
      frames.push({ source: null, message });
    },
    onMessageToSource(source, message) {
      frames.push({ source, message });
      return boundaries.send?.(source, message);
    },
  });
  onTestFinished(async () => {
    try {
      await session.cleanup();
      await agentMessages.close();
      for (const agent of agentManager.listAgents({ includeInternal: true }))
        await agentManager.closeAgent(agent.id);
      await agentManager.flushForShutdown();
    } finally {
      await timeline.close();
      projectConfigStore.dispose();
      workspaceFileObserver.dispose();
    }
  });
  function connect(name: string, capabilities: Record<string, boolean> = {}) {
    const source = { name };
    session.updateClientCapabilities(
      {
        [CLIENT_CAPS.ownedSubscriptions]: true,
        [CLIENT_CAPS.projectlessWorkspaces]: true,
        ...capabilities,
      },
      source,
    );
    return source;
  }
  async function rpc(source: object, request: SessionInboundMessage) {
    await session.handleMessage(request, source);
    const sent = frames.splice(0);
    expect(sent.map((frame) => frame.source)).toEqual([source]);
    const reply = sent[0];
    if (!reply) throw new Error(`Missing response for ${request.type}`);
    return reply.message;
  }
  async function open(source: object) {
    await mkdir(cwd, { recursive: true });
    const result = await rpc(source, { type: "open_project_request", requestId: "open", cwd });
    if (result.type !== "open_project_response" || !result.payload.workspace)
      throw new Error(`Could not open project: ${JSON.stringify(result)}`);
    return result.payload.workspace;
  }
  async function create(source: object) {
    const workspace = await open(source);
    const reply = await rpc(source, {
      type: "create_agent_request",
      requestId: "create",
      workspaceId: workspace.id,
      labels: {},
      config: { provider: "claude", cwd, model: "offline", title: "Editor" },
    });
    expect(reply).toMatchObject({
      type: "status",
      payload: {
        status: "agent_created",
        requestId: "create",
        agentId,
        agent: { id: agentId, workspaceId: workspace.id, cwd, provider: "claude" },
      },
    });
    await agentManager.flush();
    return workspace;
  }
  return {
    session,
    frames,
    connect,
    rpc,
    open,
    create,
    cwd,
    paseoHome,
    root,
    provider,
    agentManager,
    agentStorage,
    agentMessages,
    workspaceRegistry,
    projectRegistry,
    created,
    resumed,
    imported,
    naming,
  };
}

test("directory registration rolls back after checkout lookup fails; adding and reopening reuse the recovered project", async () => {
  let offline = true;
  const { connect, rpc, root, cwd, projectRegistry, workspaceRegistry } = clientHost({
    checkout() {
      if (offline) throw new Error("Checkout index unavailable");
    },
  });
  const source = connect("projects");
  const add = {
    type: "project.add.request",
    requestId: "add",
    cwd,
  } satisfies SessionInboundMessage;
  expect(await rpc(source, add)).toEqual({
    type: "project.add.response",
    payload: {
      requestId: "add",
      project: null,
      errorCode: "directory_not_found",
      error: `Directory not found: ${cwd}`,
    },
  });
  const create = {
    type: "project.create_directory.request",
    parentPath: root,
    name: "editor",
    requestId: "folder",
  } satisfies SessionInboundMessage;
  expect(await rpc(source, create)).toEqual({
    type: "project.create_directory.response",
    payload: {
      requestId: "folder",
      directoryPath: cwd,
      project: null,
      errorCode: "registration_failed",
      error: "Failed to register project: Checkout index unavailable",
    },
  });
  expect(await readdir(root)).not.toContain("editor");
  expect(await projectRegistry.list()).toEqual([]);
  offline = false;
  const result = await rpc(source, { ...create, requestId: "retry" });
  expect(result).toMatchObject({
    type: "project.create_directory.response",
    payload: {
      requestId: "retry",
      directoryPath: cwd,
      project: { projectDisplayName: "editor", projectRootPath: cwd, projectKind: "non_git" },
      error: null,
      errorCode: null,
    },
  });
  if (result.type !== "project.create_directory.response" || !result.payload.project)
    throw new Error("Missing project");
  const { project } = result.payload;
  expect(await rpc(source, add)).toEqual({
    type: "project.add.response",
    payload: { requestId: "add", project, error: null },
  });
  const open = {
    type: "open_project_request",
    requestId: "open",
    cwd,
  } satisfies SessionInboundMessage;
  offline = true;
  expect(await rpc(source, open)).toEqual({
    type: "open_project_response",
    payload: { requestId: "open", workspace: null, error: "Checkout index unavailable" },
  });
  offline = false;
  const opened = await rpc(source, open);
  expect(opened).toMatchObject({
    type: "open_project_response",
    payload: {
      requestId: "open",
      workspace: {
        projectId: project.projectId,
        workspaceDirectory: cwd,
        workspaceKind: "directory",
      },
      error: null,
    },
  });
  expect(await rpc(source, open)).toEqual(opened);
  expect(await projectRegistry.list()).toHaveLength(1);
  expect(await workspaceRegistry.listActive()).toHaveLength(1);
});

test("workspace creation retries the same reserved IDs after a missing directory and resumes at the agent stage after startup fails", async () => {
  let ready = false;
  const { session, connect, rpc, cwd, workspaceRegistry, created, naming, frames } = clientHost({
    async creating() {
      if (!ready) throw new Error("Provider starting");
    },
  });
  const writer = connect("create");
  const inspector = connect("inspector");
  const idempotencyKey = "editor-bootstrap";
  const operation = {
    type: "workspace.create.request",
    workspaceId,
    idempotencyKey,
    requestId: "missing",
    title: "  Editor  ",
    source: { kind: "directory", path: cwd },
    agent: {
      agentId,
      labels: { role: "reviewer" },
      config: { provider: "claude", cwd, model: "offline", title: "Review" },
    },
  } satisfies SessionInboundMessage;
  const watch = {
    type: "creation.subscribe.request",
    kind: "workspace",
    idempotencyKey,
    requestId: "watch",
  } satisfies SessionInboundMessage;
  const observation = await rpc(inspector, watch);
  if (observation.type !== "creation.subscribe.response" || !observation.payload.subscriptionId)
    throw new Error("Missing observer");
  const { subscriptionId } = observation.payload;
  expect(observation.payload).toEqual({
    requestId: "watch",
    snapshot: null,
    error: null,
    subscriptionId,
  });
  await session.handleMessage(operation, writer);
  expect(frames.splice(0)).toMatchObject([
    {
      source: inspector,
      message: {
        type: "workspace.create.update",
        payload: {
          subscriptionId,
          phase: "failed",
          revision: 1,
          failedStage: "workspace",
          outcomeUnknown: false,
          errorCode: "directory_not_found",
          workspaceId,
          agentId,
        },
      },
    },
    {
      source: writer,
      message: {
        type: "workspace.create.response",
        payload: {
          requestId: "missing",
          workspace: null,
          error: `Directory not found: ${cwd}`,
          errorCode: "directory_not_found",
        },
      },
    },
  ]);
  expect(await workspaceRegistry.listAll()).toEqual([]);
  await mkdir(cwd);
  await session.handleMessage({ ...operation, requestId: "first" }, writer);
  expect(frames.splice(0)).toMatchObject([
    {
      source: inspector,
      message: {
        type: "workspace.create.update",
        payload: { subscriptionId, phase: "accepted", revision: 2, error: null },
      },
    },
    {
      source: null,
      message: {
        type: "workspace_update",
        payload: {
          kind: "upsert",
          workspace: {
            id: workspaceId,
            workspaceDirectory: cwd,
            status: "running",
            title: "Editor",
          },
        },
      },
    },
    {
      source: inspector,
      message: {
        type: "workspace.create.update",
        payload: {
          subscriptionId,
          phase: "workspace_ready",
          revision: 3,
          workspace: { id: workspaceId, title: "Editor" },
        },
      },
    },
    {
      source: inspector,
      message: {
        type: "workspace.create.update",
        payload: {
          subscriptionId,
          phase: "failed",
          revision: 4,
          failedStage: "agent",
          error: "Provider starting",
          outcomeUnknown: false,
        },
      },
    },
    {
      source: writer,
      message: {
        type: "workspace.create.response",
        payload: { requestId: "first", workspace: { id: workspaceId }, error: "Provider starting" },
      },
    },
  ]);
  expect(
    await rpc(inspector, {
      type: "subscription.release.request",
      requestId: "release",
      subscriptionId,
    }),
  ).toEqual({
    type: "subscription.release.response",
    payload: { requestId: "release", subscriptionId },
  });
  ready = true;
  const success = await rpc(writer, { ...operation, requestId: "retry" });
  expect(success).toMatchObject({
    type: "workspace.create.response",
    payload: {
      requestId: "retry",
      workspace: { id: workspaceId, title: "Editor", workspaceDirectory: cwd },
      agent: { id: agentId, workspaceId, cwd, labels: { role: "reviewer" } },
      creation: { phase: "completed", revision: 7, workspaceId, agentId, error: null },
      error: null,
    },
  });
  expect(await rpc(inspector, { ...watch, subscribe: false, requestId: "recheck" })).toMatchObject({
    type: "creation.subscribe.response",
    payload: {
      requestId: "recheck",
      snapshot: { phase: "completed", revision: 7, workspaceId, agentId, error: null },
      error: null,
    },
  });
  expect(await workspaceRegistry.listActive()).toMatchObject([
    { workspaceId, cwd, title: "Editor" },
  ]);
  expect(created.map((config) => config.cwd)).toEqual([cwd, cwd]);
  expect(naming).toHaveLength(1);
  expect(session.delivery.registrationCount).toBe(0);
});

test("concurrent agent creation joins one launch while conflicting input fails and an observer can leave mid-launch", async () => {
  const entered = barrier();
  const start = barrier();
  const { session, connect, rpc, frames, open, cwd, created, agentManager } = clientHost({
    async creating() {
      entered.release();
      await start.waiting;
    },
  });
  const left = connect("left");
  const right = connect("right");
  const observer = connect("observer");
  const workspace = await open(left);
  const request = {
    type: "agent.create.request",
    agentId,
    workspaceId: workspace.id,
    requestId: "start",
    idempotencyKey: "single-editor",
    labels: { lane: "code" },
    metadata: { page: 2 },
    config: { provider: "claude", model: "offline", cwd },
  } satisfies SessionInboundMessage;
  const initiating = session.handleMessage({ ...request, subscribe: true }, left);
  try {
    await entered.waiting;
    expect(frames.splice(0)).toMatchObject([
      {
        source: left,
        message: {
          type: "agent.create.update",
          payload: { phase: "accepted", revision: 0, agentId, workspaceId: workspace.id },
        },
      },
    ]);
    const observation = await rpc(observer, {
      type: "creation.subscribe.request",
      kind: "agent",
      requestId: "inspect",
      idempotencyKey: request.idempotencyKey,
    });
    if (observation.type !== "creation.subscribe.response" || !observation.payload.subscriptionId)
      throw new Error("No in-flight creation");
    const { subscriptionId } = observation.payload;
    expect(observation.payload.snapshot).toMatchObject({
      kind: "agent",
      agentId,
      phase: "accepted",
      revision: 0,
    });
    const joining = session.handleMessage(request, right);
    expect(
      await rpc(observer, { ...request, requestId: "conflict", metadata: { page: 3 } }),
    ).toEqual({
      type: "agent.create.response",
      payload: { requestId: "conflict", agent: null, error: "agent_request_key_conflict" },
    });
    expect(
      await rpc(observer, {
        type: "subscription.release.request",
        subscriptionId,
        requestId: "stop",
      }),
    ).toEqual({
      type: "subscription.release.response",
      payload: { subscriptionId, requestId: "stop" },
    });
    start.release();
    await Promise.all([initiating, joining]);
  } finally {
    start.release();
  }
  const final = {
    type: "agent.create.response",
    payload: {
      requestId: "start",
      agent: { id: agentId, workspaceId: workspace.id, metadata: { page: 2 } },
      creation: { revision: 2, phase: "completed", agentId },
      error: null,
    },
  };
  expect(
    frames.filter((frame) => frame.source === left).map((frame) => frame.message),
  ).toMatchObject([
    { type: "agent.create.update", payload: { phase: "agent_ready", revision: 1, agentId } },
    { type: "agent.create.update", payload: { phase: "completed", revision: 2, agentId } },
    final,
  ]);
  expect(
    frames.filter((frame) => frame.source === right).map((frame) => frame.message),
  ).toMatchObject([final]);
  expect(frames).toHaveLength(4);
  expect(created.map((config) => config.model)).toEqual(["offline"]);
  expect(agentManager.listAgents().map((agent) => agent.id)).toEqual([agentId]);
  expect(session.delivery.registrationCount).toBe(0);
});

test("a background caller creates a managed child workspace without publishing it to the ordinary sidebar", async () => {
  const { session, connect, open, agentStorage, rpc, paseoHome, workspaceRegistry } = clientHost();
  const source = connect("workspaces");
  const owner = await open(source);
  const request = {
    type: "workspace.create.request",
    source: { kind: "managed_directory" },
    requestId: "child",
    workspaceId,
    callerAgentId: agentId,
    title: "   Review notes   ",
    metadata: { lane: "review" },
  } satisfies SessionInboundMessage;
  await agentStorage.upsert({
    id: agentId,
    workspaceId: owner.id,
    cwd: owner.workspaceDirectory,
    provider: "claude",
    lastStatus: "closed",
    metadata: {},
    labels: {},
    background: true,
    createdBy: { clientId: "original", clientName: "Original" },
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-02T00:00:00.000Z",
  });
  const directory = join(paseoHome, "workspaces", workspaceId);
  expect(await rpc(source, request)).toMatchObject({
    type: "workspace.create.response",
    payload: {
      requestId: "child",
      error: null,
      workspace: {
        id: workspaceId,
        name: "Review notes",
        workspaceDirectory: directory,
        projectId: null,
        parentWorkspaceId: owner.id,
        background: true,
        metadata: { lane: "review" },
      },
      creation: { phase: "completed", revision: 2, workspaceId, agentId: null },
    },
  });
  expect(await workspaceRegistry.get(workspaceId)).toMatchObject({
    cwd: directory,
    background: true,
    parentWorkspaceId: owner.id,
    isPaseoOwnedDirectory: true,
  });
  const openChild = {
    type: "open_project_request",
    requestId: "reopen",
    cwd: directory,
  } satisfies SessionInboundMessage;
  const old = { name: "old" };
  session.updateClientCapabilities({ [CLIENT_CAPS.ownedSubscriptions]: true }, old);
  expect(await rpc(old, openChild)).toEqual({
    type: "open_project_response",
    payload: {
      requestId: "reopen",
      workspace: null,
      error: "Opening a projectless workspace requires a newer client",
    },
  });
  const foreground = await rpc(source, openChild);
  expect(foreground).toMatchObject({
    type: "open_project_response",
    payload: {
      requestId: "reopen",
      workspace: { workspaceDirectory: directory, background: false, projectId: null },
      error: null,
    },
  });
  if (foreground.type !== "open_project_response" || !foreground.payload.workspace)
    throw new Error("Missing foreground workspace");
  expect(foreground.payload.workspace.id).not.toBe(workspaceId);
  expect(await rpc(source, openChild)).toEqual(foreground);
  expect(await workspaceRegistry.get(workspaceId)).toMatchObject({
    background: true,
    parentWorkspaceId: owner.id,
    title: "Review notes",
  });
  expect(await readdir(join(paseoHome, "workspaces"))).toEqual([workspaceId]);
});

test("importing the same saved session concurrently assigns one agent and removes that handle from subsequent discovery", async () => {
  const { open, connect, cwd, provider, session, frames, imported, rpc, agentManager } =
    clientHost();
  const first = connect("first");
  const other = connect("other");
  const workspace = await open(first);
  provider.history = [
    { type: "user_message", text: "Improve layout", messageId: "original" },
    { type: "assistant_message", text: "Layout ready" },
  ];
  const list = {
    type: "fetch_recent_provider_sessions_request",
    cwd,
    providers: ["claude"],
    requestId: "list",
  } satisfies SessionInboundMessage;
  expect(await rpc(first, list)).toEqual({
    type: "fetch_recent_provider_sessions_response",
    payload: {
      requestId: "list",
      entries: [
        {
          providerId: "claude",
          providerLabel: "Offline Claude",
          providerHandleId: provider.id,
          cwd,
          title: "Imported editor",
          firstPromptPreview: "Improve layout",
          lastPromptPreview: "Check styles",
          lastActivityAt: "2026-11-10T12:30:00.000Z",
        },
      ],
    },
  });
  const request = {
    type: "import_agent_request",
    providerId: "claude",
    providerHandleId: provider.id,
    workspaceId: workspace.id,
    requestId: "import",
    cwd,
    labels: { origin: "history" },
  } satisfies SessionInboundMessage;
  expect(await rpc(first, { ...request, newWorkspace: true })).toEqual({
    type: "status",
    payload: {
      status: "agent_create_failed",
      requestId: "import",
      error: "Import targets either workspaceId or a new workspace, not both",
    },
  });
  await Promise.all([session.handleMessage(request, first), session.handleMessage(request, other)]);
  expect(frames.splice(0)).toMatchObject([
    {
      source: first,
      message: {
        type: "status",
        payload: {
          status: "agent_resumed",
          requestId: "import",
          agentId,
          timelineSize: 2,
          agent: { id: agentId, cwd, workspaceId: workspace.id, labels: { origin: "history" } },
        },
      },
    },
    {
      source: other,
      message: {
        type: "status",
        payload: {
          status: "agent_create_failed",
          requestId: "import",
          error: `Provider session is already imported: ${provider.id}`,
          errorCode: "unknown",
        },
      },
    },
  ]);
  await agentManager.flush();
  expect(imported).toEqual([provider.id]);
  expect(await rpc(other, list)).toEqual({
    type: "fetch_recent_provider_sessions_response",
    payload: { requestId: "list", entries: [], filteredAlreadyImportedCount: 1 },
  });
});

test("resume chooses the most recently active archived record, restores its archive stamp on failure and reapplies explicit overrides on retry", async () => {
  let fail = true;
  const { connect, open, rpc, agentStorage, cwd, resumed, provider } = clientHost({
    async resuming() {
      if (fail) throw new Error("History service busy");
    },
  });
  const source = connect("resume");
  const workspace = await open(source);
  const previousId = "82a8623b-d21c-4aec-85d1-ff8b02b2fc02";
  const handle = provider.describePersistence();
  const archivedAt = "2026-12-11T00:00:00.000Z";
  const record = {
    id: previousId,
    provider: "claude",
    cwd,
    workspaceId: workspace.id,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-05T00:00:00.000Z",
    lastStatus: "closed",
    archivedAt,
    persistence: handle,
    labels: {},
    metadata: {},
    config: { model: "original" },
  } as const;
  await agentStorage.upsert(record);
  await agentStorage.upsert({
    ...record,
    id: agentId,
    updatedAt: "2026-12-04T00:00:00.000Z",
    lastActivityAt: "2026-12-10T00:00:00.000Z",
    config: { model: "recent" },
  });
  const request = {
    type: "resume_agent_request",
    handle,
    requestId: "resume",
  } satisfies SessionInboundMessage;
  expect(await rpc(source, request)).toEqual({
    type: "rpc_error",
    payload: {
      requestId: "resume",
      requestType: request.type,
      error: "History service busy",
      code: "agent_resume_failed",
    },
  });
  expect((await agentStorage.get(agentId))?.archivedAt).toBe(archivedAt);
  expect(resumed.map(([, config]) => config?.model)).toEqual(["recent"]);
  fail = false;
  expect(
    await rpc(source, { ...request, requestId: "retry", overrides: { model: "replacement" } }),
  ).toMatchObject({
    type: "status",
    payload: {
      status: "agent_resumed",
      requestId: "retry",
      agentId,
      timelineSize: 0,
      agent: {
        id: agentId,
        provider: "claude",
        workspaceId: workspace.id,
        model: "replacement",
        archivedAt: null,
      },
    },
  });
  expect(resumed.map(([, config]) => config?.model)).toEqual(["recent", "replacement"]);
  expect((await agentStorage.get(previousId))?.archivedAt).toBe(archivedAt);
  expect((await agentStorage.get(agentId))?.archivedAt).toBeNull();
});

test("an observed conversation exposes one rewind to a capable source and one replacement to a pre-rewind source", async () => {
  const { connect, create, rpc, agentManager, session, frames, provider } = clientHost();
  const editor = connect("editor", { [CLIENT_CAPS.timelineRewindOperations]: true });
  const mirror = connect("mirror");
  await create(editor);
  const send = {
    type: "send_agent_message_request",
    requestId: "start",
    agentId,
    messageId: "first",
    text: "First draft",
  } satisfies SessionInboundMessage;
  expect(await rpc(editor, send)).toEqual({
    type: "send_agent_message_response",
    payload: { requestId: "start", agentId, accepted: true, error: null },
  });
  const wait = {
    type: "wait_for_finish_request",
    agentId,
    requestId: "finish",
  } satisfies SessionInboundMessage;
  expect(await rpc(editor, wait)).toMatchObject({
    type: "wait_for_finish_response",
    payload: {
      requestId: "finish",
      status: "idle",
      lastMessage: "reply to First draft",
      final: { id: agentId, status: "idle" },
      error: null,
    },
  });
  expect(await rpc(mirror, { ...send, requestId: "duplicate" })).toEqual({
    type: "send_agent_message_response",
    payload: { requestId: "duplicate", agentId, accepted: true, error: null },
  });
  expect(await rpc(mirror, { ...send, requestId: "conflict", text: "Changed draft" })).toEqual({
    type: "send_agent_message_response",
    payload: {
      requestId: "conflict",
      agentId,
      accepted: false,
      error: "agent_request_key_conflict",
    },
  });
  await agentManager.flush();
  const head = await agentManager.getLoadedTimelineHead(agentId);
  if (!head) throw new Error("Expected an active history");
  expect(head.seq).toBe(2);
  const observe = async (source: object, seq: number, expected: "current" | "behind") => {
    const response = await rpc(source, {
      type: "agent.timeline.set_subscription.request",
      requestId: "watch",
      agentIds: [agentId, agentId],
      cursors: { [agentId]: { epoch: head.epoch, seq } },
    });
    if (
      response.type !== "agent.timeline.set_subscription.response" ||
      !response.payload.subscriptionId
    )
      throw new Error("Missing stream ID");
    expect(response.payload).toMatchObject({
      requestId: "watch",
      agentIds: [agentId],
      timelines: { [agentId]: expected },
    });
    return response.payload;
  };
  const modern = await observe(editor, head.seq, "current");
  const legacy = await observe(mirror, 1, "behind");
  expect(modern.agents).toMatchObject({ [agentId]: { id: agentId, provider: "claude" } });
  expect(legacy.agents).toEqual({});
  await session.handleMessage(
    { ...send, requestId: "again", messageId: "second", text: "Second draft" },
    editor,
  );
  await session.handleMessage(wait, editor);
  await agentManager.flush();
  const turn = frames.splice(0);
  expect(turn).toContainEqual({
    source: editor,
    message: {
      type: "send_agent_message_response",
      payload: { requestId: "again", agentId, accepted: true, error: null },
    },
  });
  for (const source of [editor, mirror]) {
    const stream = turn.filter(
      (frame) =>
        frame.source === source &&
        frame.message.type === "agent_stream" &&
        frame.message.payload.event.type === "timeline",
    );
    const subscriptionId = source === editor ? modern.subscriptionId : legacy.subscriptionId;
    expect(stream).toMatchObject([
      {
        message: {
          payload: {
            subscriptionId,
            agentId,
            epoch: head.epoch,
            seq: 3,
            event: { item: { type: "user_message", text: "Second draft" } },
          },
        },
      },
      {
        message: {
          payload: {
            subscriptionId,
            agentId,
            epoch: head.epoch,
            seq: 4,
            event: { item: { type: "assistant_message", text: "reply to Second draft" } },
          },
        },
      },
    ]);
  }
  const rewind = {
    type: "agent.rewind.request",
    requestId: "rewind",
    agentId,
    messageId: "second",
    mode: "conversation",
  } satisfies SessionInboundMessage;
  provider.nextRewind = { kind: "not_applied", message: "Review in progress" };
  expect(await rpc(editor, rewind)).toEqual({
    type: "agent.rewind.response",
    payload: { requestId: "rewind", agentId, ok: false, error: "Review in progress" },
  });
  await session.handleMessage({ ...rewind, requestId: "retry" }, editor);
  expect(frames.splice(0)).toEqual([
    {
      source: editor,
      message: {
        type: "agent.timeline.rewind",
        payload: {
          subscriptionId: modern.subscriptionId,
          agentId,
          epoch: head.epoch,
          seq: 5,
          retireFromSeq: 3,
        },
      },
    },
    {
      source: mirror,
      message: {
        type: "agent.timeline.replacement",
        payload: { subscriptionId: legacy.subscriptionId, agentId, epoch: `${head.epoch}.r1` },
      },
    },
    {
      source: editor,
      message: {
        type: "agent.rewind.response",
        payload: { requestId: "retry", agentId, ok: true, error: null },
      },
    },
  ]);
  expect(provider.recordedRewinds).toEqual([
    { mode: "conversation", messageId: "provider-2" },
    { mode: "conversation", messageId: "provider-2" },
  ]);
  expect(
    await rpc(mirror, {
      type: "agent.timeline.list_prompts.request",
      agentId,
      requestId: "prompts",
    }),
  ).toMatchObject({
    type: "agent.timeline.list_prompts.response",
    payload: {
      epoch: `${head.epoch}.r1`,
      prompts: [{ seq: 1, preview: "First draft" }],
      error: null,
    },
  });
  session.clearAgentTimelineSubscription(editor);
  session.clearAgentTimelineSubscription(mirror);
  await session.cleanup();
  expect(session.delivery.registrationCount).toBe(0);
});

test("two windows share an interrupted agent reload, both see the failure, and a later retry reopens the saved agent", async () => {
  const reached = barrier();
  const proceed = barrier();
  let fail = true;
  const { session, connect, create, provider, rpc, resumed, agentManager, frames, agentStorage } =
    clientHost({
      async resuming() {
        if (fail) {
          reached.release();
          await proceed.waiting;
          throw new Error("History reader busy");
        }
      },
    });
  const first = connect("one");
  const second = connect("two");
  const workspace = await create(first);
  provider.holdTurns = true;
  expect(
    await rpc(first, {
      type: "send_agent_message_request",
      requestId: "hold",
      agentId,
      text: "Review typography",
    }),
  ).toEqual({
    type: "send_agent_message_response",
    payload: { requestId: "hold", agentId, accepted: true, error: null },
  });
  expect(agentManager.hasInFlightRun(agentId)).toBe(true);
  const refresh = {
    type: "refresh_agent_request",
    requestId: "reload",
    agentId,
  } satisfies SessionInboundMessage;
  const a = session.handleMessage(refresh, first);
  try {
    await reached.waiting;
    expect(provider.aborted).toBe(true);
    const b = session.handleMessage(refresh, second);
    expect(session.getRuntimeMetrics().inflightRequests).toBe(2);
    expect(frames).toEqual([]);
    proceed.release();
    await Promise.all([a, b]);
  } finally {
    proceed.release();
  }
  const error = {
    type: "rpc_error",
    payload: {
      requestType: refresh.type,
      requestId: "reload",
      code: "agent_refresh_failed",
      error: "History reader busy",
    },
  };
  expect(frames.splice(0)).toEqual([
    { source: first, message: error },
    { source: second, message: error },
  ]);
  expect(resumed.map(([handle]) => handle.sessionId)).toEqual([provider.id]);
  expect((await agentStorage.get(agentId))?.workspaceId).toBe(workspace.id);
  fail = false;
  provider.history = [
    { type: "user_message", messageId: "original", text: "Review typography" },
    { type: "assistant_message", text: "Review complete" },
  ];
  const result = await rpc(second, { ...refresh, requestId: "again" });
  expect(result).toMatchObject({
    type: "status",
    payload: { status: "agent_refreshed", agentId, requestId: "again", timelineSize: 2 },
  });
  expect(resumed.map(([handle]) => handle.sessionId)).toEqual([provider.id, provider.id]);
  expect(agentManager.hasInFlightRun(agentId)).toBe(false);
  expect(session.getRuntimeMetrics().inflightRequests).toBe(0);
});

test("a queued provider change stays on the original running agent until the user withdraws it and cancels that turn", async () => {
  const { connect, create, rpc, provider, agentManager, agentMessages } = clientHost();
  const editor = connect("editor");
  const queue = connect("queue");
  await create(editor);
  provider.holdTurns = true;
  const send = {
    type: "send_agent_message_request",
    requestId: "hold",
    agentId,
    text: "Keep running",
  } satisfies SessionInboundMessage;
  expect(await rpc(editor, send)).toEqual({
    type: "send_agent_message_response",
    payload: { requestId: "hold", agentId, accepted: true, error: null },
  });
  const switchRequest = {
    type: "agent.provider.switch.request",
    agentId,
    provider: "codex",
    model: "offline-review",
    text: "Check the editor",
    messageId: "review-once",
    requestId: "switch",
  } satisfies SessionInboundMessage;
  expect(await rpc(queue, { ...switchRequest, agentId: "missing" })).toEqual({
    type: "agent.provider.switch.response",
    payload: {
      requestId: "switch",
      agentId: "missing",
      accepted: false,
      error: "Agent not found: missing",
    },
  });
  const queued = { ...switchRequest, activeTurnBehavior: "queue" } satisfies SessionInboundMessage;
  expect(await rpc(queue, queued)).toMatchObject({
    type: "agent.provider.switch.response",
    payload: {
      requestId: "switch",
      agentId,
      accepted: true,
      deliveryStatus: "queued",
      messageId: "review-once",
      agent: { id: agentId, status: "running", provider: "claude" },
      error: null,
    },
  });
  expect(
    await rpc(editor, { ...queued, requestId: "other", text: "Different handoff" }),
  ).toMatchObject({
    type: "agent.provider.switch.response",
    payload: { requestId: "other", agentId, accepted: false, error: "agent_request_key_conflict" },
  });
  expect(await agentMessages.list(agentId)).toMatchObject({
    held: false,
    items: [
      {
        id: "review-once",
        text: "Check the editor",
        providerSwitch: { provider: "codex", model: "offline-review" },
      },
    ],
  });
  expect(
    await rpc(queue, {
      type: "agent.queue.withdraw.request",
      agentId,
      messageId: "review-once",
      requestId: "undo",
    }),
  ).toMatchObject({
    type: "agent.queue.withdraw.response",
    payload: {
      requestId: "undo",
      agentId,
      messageId: "review-once",
      withdrawn: true,
      item: {
        text: "Check the editor",
        providerSwitch: { provider: "codex", model: "offline-review" },
      },
      reason: null,
      error: null,
    },
  });
  expect(await agentMessages.list(agentId)).toEqual({ held: false, items: [] });
  expect(provider.aborted).toBe(false);
  const cancel = {
    type: "cancel_agent_request",
    requestId: "cancel",
    agentId,
  } satisfies SessionInboundMessage;
  expect(await rpc(editor, { ...cancel, agentId: "missing" })).toEqual({
    type: "cancel_agent_response",
    payload: {
      requestId: "cancel",
      agentId: "missing",
      agent: null,
      error: "Agent missing not found",
    },
  });
  expect(await rpc(editor, cancel)).toMatchObject({
    type: "cancel_agent_response",
    payload: {
      requestId: "cancel",
      agentId,
      agent: { id: agentId, status: "idle", provider: "claude" },
      error: null,
    },
  });
  expect(provider.aborted).toBe(true);
  expect(agentManager.hasInFlightRun(agentId)).toBe(false);
});
