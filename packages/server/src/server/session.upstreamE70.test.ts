import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { decodePluginFrame, PluginFrameOpcode } from "@getpaseo/protocol/binary-frames/index";
import { CLIENT_CAPS } from "@getpaseo/protocol/client-capabilities";
import pino from "pino";
import { expect, onTestFinished, test, vi } from "vitest";
import { createTestProjectConfigStore } from "../test-utils/project-config-store.js";
import { createTempDirSync } from "../test-utils/temp-dir.js";
import { ProjectIconStore } from "../utils/project-custom-icon.js";
import type { AgentManager } from "./agent/agent-manager.js";
import { AgentStorage, type StoredAgentRecord } from "./agent/agent-storage.js";
import { AgentBackgroundWorkStore } from "./agent/background-work/index.js";
import { ProviderSubagentStore } from "./agent/provider-subagents/store.js";
import { AgentTimeline } from "./agent/timeline/index.js";
import { createAgentMessageDelivery } from "./agent/agent-messages/index.js";
import { createMemoryAgentMessageQueueStore } from "./agent/agent-messages/internal/memory-store.js";
import { writeJsonFileAtomic } from "./atomic-file.js";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import { DirectorySyncService } from "./directory-sync/index.js";
import { FileObserver } from "./file-explorer/observer.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "./messages.js";
import {
  BufferedPluginSubscription,
  type PluginRuntimeSubscription,
} from "./plugins/runtime-subscription.js";
import { Session, type SessionOptions } from "./session.js";
import { createStub } from "./test-utils/class-mocks.js";
import { createWorkspaceLabelService } from "./workspace-labels/index.js";
import {
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
  FileBackedProjectRegistry,
  FileBackedWorkspaceRegistry,
  type ProjectRegistry,
  type WorkspaceRegistry,
} from "./workspace-registry.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";

type Runtime = NonNullable<SessionOptions["pluginRuntime"]>;
type PluginPort = Pick<Runtime, "subscribePluginRpc" | "invokePluginRpc">;

type RegistryOptions = ConstructorParameters<typeof FileBackedWorkspaceRegistry>[2];

function openSession(
  port: Partial<PluginPort>,
  binaryChannel = true,
  registryOptions?: RegistryOptions,
) {
  const paseoHome = createTempDirSync("session-rpc-");
  const logger = pino({ level: "silent" });
  const registryPath = join(paseoHome, "projects", "workspaces.v2.json");
  const workspaceRegistry = new FileBackedWorkspaceRegistry(registryPath, logger, registryOptions);
  const fixture = startSession(
    {
      logger,
      paseoHome,
      pluginRuntime: createStub<Runtime>(port),
      projectIconStore: new ProjectIconStore({ paseoHome }),
      projectRegistry: new FileBackedProjectRegistry(join(paseoHome, "projects.json"), logger),
      workspaceRegistry,
      workspaceLabelService: createWorkspaceLabelService({ paseoHome, workspaceRegistry }),
      agentStorage: new AgentStorage(join(paseoHome, "agents"), logger),
    },
    binaryChannel,
  );
  return {
    ...fixture,
    workspaceRegistry,
    reopenRegistry: () => new FileBackedWorkspaceRegistry(registryPath, logger),
  };
}

function startSession(
  stores: Pick<
    SessionOptions,
    | "logger"
    | "paseoHome"
    | "projectIconStore"
    | "projectRegistry"
    | "workspaceRegistry"
    | "workspaceLabelService"
    | "agentStorage"
  > &
    Partial<
      Pick<
        SessionOptions,
        | "pluginRuntime"
        | "directorySync"
        | "agentManager"
        | "agentMessages"
        | "providerSnapshotManager"
      >
    >,
  binaryChannel: boolean,
) {
  const workspaceFileObserver = new FileObserver();
  const projectConfigStore = createTestProjectConfigStore();
  const frames: Array<{
    source: object | null;
    message: SessionOutboundMessage | ReturnType<typeof decodePluginFrame>;
  }> = [];
  const session = new Session({
    clientId: "offline-windows",
    clientName: "Offline windows",
    clientType: "browser",
    permissions: OWNER_PERMISSIONS,
    ...stores,
    onMessage(message) {
      frames.push({ source: null, message });
    },
    onMessageToSource(source, message) {
      frames.push({ source, message });
    },
    onBinaryMessage: binaryChannel
      ? (bytes) => {
          frames.push({ source: null, message: decodePluginFrame(bytes) });
        }
      : undefined,
    onBinaryMessageToSource: binaryChannel
      ? async (source, bytes) => {
          frames.push({ source, message: decodePluginFrame(bytes) });
        }
      : undefined,
    workspaceFileObserver,
    projectConfigStore,
    workspaceRuntimeStore: createWorkspaceRuntimeStore(),
    agentMessages:
      stores.agentMessages ??
      createStub<SessionOptions["agentMessages"]>({
        onChange: () => () => {},
      } satisfies Pick<SessionOptions["agentMessages"], "onChange">),
    agentManager:
      stores.agentManager ??
      createStub<SessionOptions["agentManager"]>({
        listAgents: () => [],
        listProviderSubagentActivity: async () => [],
      } satisfies Pick<
        SessionOptions["agentManager"],
        "listAgents" | "listProviderSubagentActivity"
      >),
    messageReceipts: createStub<SessionOptions["messageReceipts"]>({}),
    creationService: createStub<SessionOptions["creationService"]>({}),
    downloadTokenStore: createStub<SessionOptions["downloadTokenStore"]>({}),
    pushNotifications: createStub<SessionOptions["pushNotifications"]>({}),
    scheduleService: createStub<SessionOptions["scheduleService"]>({}),
    checkoutDiffManager: createStub<SessionOptions["checkoutDiffManager"]>({}),
    workspaceGitService: createStub<SessionOptions["workspaceGitService"]>({}),
    workspaceAutoName: createStub<SessionOptions["workspaceAutoName"]>({}),
    daemonConfigStore: createStub<SessionOptions["daemonConfigStore"]>({}),
    providerSnapshotManager:
      stores.providerSnapshotManager ?? createStub<SessionOptions["providerSnapshotManager"]>({}),
    stt: null,
    tts: null,
    terminalManager: null,
  });
  onTestFinished(async () => {
    try {
      await session.cleanup();
    } finally {
      projectConfigStore.dispose();
      workspaceFileObserver.dispose();
    }
  });
  function connect(name: string, binary = binaryChannel) {
    const source = { name };
    session.updateClientCapabilities(
      {
        [CLIENT_CAPS.ownedSubscriptions]: true,
        [CLIENT_CAPS.pluginBinaryPayloads]: binary,
      },
      source,
    );
    return source;
  }
  return { session, frames, connect };
}

// Only the plugin process is offline. Use its production buffer so events can arrive before ready.
function stream(ready: Promise<void> = Promise.resolve()) {
  const buffer = new BufferedPluginSubscription();
  let released = false;
  let attachments = 0;
  const subscription: PluginRuntimeSubscription = {
    ready,
    attach(sink) {
      attachments++;
      buffer.attach(sink);
    },
    release() {
      released = true;
      buffer.released();
    },
  };
  return { buffer, subscription, state: () => ({ released, attachments }) };
}

function watch(requestId: string) {
  return {
    type: "plugin.rpc.subscribe.request",
    pluginId: "preview",
    method: "watch",
    input: { document: "readme" },
    requestId,
  } satisfies SessionInboundMessage;
}

function activeId(session: Session, source: object): string {
  const ids = session.delivery.subscriptionIds(source, "plugin-rpc");
  if (ids.length !== 1 || !ids[0]) throw new Error(`Expected one active stream, got ${ids.length}`);
  return ids[0];
}

test("a failed subscription drops buffered events; retry acknowledges before JSON, bytes and remote close", async () => {
  const calls: Parameters<PluginPort["subscribePluginRpc"]>[] = [];
  const retry = stream();
  const rejected = stream(
    new Promise<void>((_resolve, reject) => {
      queueMicrotask(() => reject(new Error("preview not ready")));
    }),
  );
  rejected.buffer.event({ revision: 1 });
  const { session, connect, frames } = openSession({
    subscribePluginRpc(...args) {
      calls.push(args);
      return calls.length === 1 ? rejected.subscription : retry.subscription;
    },
  });
  const source = connect("preview-window");
  await session.handleMessage(watch("first"), source);
  expect(rejected.state()).toEqual({ released: true, attachments: 0 });
  expect(session.delivery.sourceRegistrationCount(source)).toBe(0);
  expect(frames.splice(0)).toEqual([
    {
      source,
      message: {
        type: "rpc_error",
        payload: {
          requestId: "first",
          requestType: "plugin.rpc.subscribe.request",
          code: "handler_error",
          error: "Request failed: preview not ready",
        },
      },
    },
  ]);

  retry.buffer.event({ revision: 2 });
  retry.buffer.event(Uint8Array.of(0, 255, 4));
  await session.handleMessage(watch("retry"), source);
  const subscriptionId = activeId(session, source);
  retry.buffer.closed("preview stopped");
  retry.buffer.event({ revision: 3 });
  expect(calls).toEqual([
    ["preview", "watch", { document: "readme" }],
    ["preview", "watch", { document: "readme" }],
  ]);
  expect(frames).toEqual([
    {
      source,
      message: {
        type: "plugin.rpc.subscribe.response",
        payload: { requestId: "retry", subscriptionId },
      },
    },
    {
      source,
      message: { type: "plugin.rpc.event", payload: { subscriptionId, event: { revision: 2 } } },
    },
    {
      source,
      message: {
        opcode: PluginFrameOpcode.Event,
        subscriptionId,
        payload: Uint8Array.of(0, 255, 4),
      },
    },
    {
      source,
      message: { type: "plugin.rpc.closed", payload: { subscriptionId, error: "preview stopped" } },
    },
  ]);
  expect(retry.state()).toEqual({ released: true, attachments: 1 });
  expect(session.delivery.hasDemand("plugin-rpc")).toBe(false);
});

test("disconnect during setup fences the old acknowledgement even when a new source reuses its request ID", async () => {
  let acknowledge!: () => void;
  const old = stream(
    new Promise<void>((resolve) => {
      acknowledge = resolve;
    }),
  );
  const replacement = stream();
  const streams = [old, replacement];
  const { session, connect, frames } = openSession({
    subscribePluginRpc() {
      const next = streams.shift();
      if (!next) throw new Error("Unexpected subscription");
      return next.subscription;
    },
  });
  const original = connect("original");
  const pending = session.handleMessage(watch("open"), original);
  const oldId = activeId(session, original);
  old.buffer.event({ revision: 1 });
  session.clearAgentTimelineSubscription(original);
  const source = connect("reconnected");
  await session.handleMessage(watch("open"), source);
  const subscriptionId = activeId(session, source);
  expect(subscriptionId).not.toBe(oldId);
  acknowledge();
  await pending;
  expect(old.state()).toEqual({ released: true, attachments: 0 });
  expect(session.delivery.sourceRegistrationCount(original)).toBe(0);

  await session.handleMessage(
    { type: "subscription.release.request", requestId: "stale", subscriptionId: oldId },
    source,
  );
  replacement.buffer.event({ revision: 2 });
  await session.handleMessage(
    { type: "subscription.release.request", requestId: "done", subscriptionId },
    source,
  );
  replacement.buffer.event({ revision: 3 });
  expect(frames).toEqual([
    {
      source,
      message: {
        type: "plugin.rpc.subscribe.response",
        payload: { requestId: "open", subscriptionId },
      },
    },
    {
      source,
      message: {
        type: "subscription.release.response",
        payload: { requestId: "stale", subscriptionId: oldId },
      },
    },
    {
      source,
      message: { type: "plugin.rpc.event", payload: { subscriptionId, event: { revision: 2 } } },
    },
    {
      source,
      message: {
        type: "subscription.release.response",
        payload: { requestId: "done", subscriptionId },
      },
    },
  ]);
  expect(replacement.state()).toEqual({ released: true, attachments: 1 });
  expect(session.delivery.registrationCount).toBe(0);
});

test("a binary event closes only its own subscription on a JSON-only transport", async () => {
  const preview = stream();
  const progress = stream();
  const { session, connect, frames } = openSession(
    {
      subscribePluginRpc(_plugin, method) {
        return method === "watch" ? preview.subscription : progress.subscription;
      },
    },
    false,
  );
  const source = connect("text");
  await session.handleMessage(watch("image"), source);
  const imageId = activeId(session, source);
  await session.handleMessage({ ...watch("progress"), method: "progress" }, source);
  const response = frames[1]?.message;
  if (!response || !("type" in response) || response.type !== "plugin.rpc.subscribe.response") {
    throw new Error("Missing progress subscription acknowledgement");
  }
  const progressId = response.payload.subscriptionId;
  expect(progressId).not.toBe(imageId);
  preview.buffer.event(Uint8Array.of(7));
  progress.buffer.event({ percent: 50 });
  expect(activeId(session, source)).toBe(progressId);
  expect(preview.state()).toEqual({ released: true, attachments: 1 });
  expect(progress.state()).toEqual({ released: false, attachments: 1 });
  expect(frames).toEqual([
    {
      source,
      message: {
        type: "plugin.rpc.subscribe.response",
        payload: { requestId: "image", subscriptionId: imageId },
      },
    },
    {
      source,
      message: {
        type: "plugin.rpc.subscribe.response",
        payload: { requestId: "progress", subscriptionId: progressId },
      },
    },
    {
      source,
      message: {
        type: "plugin.rpc.closed",
        payload: {
          subscriptionId: imageId,
          error: "This connection cannot carry binary plugin events",
        },
      },
    },
    {
      source,
      message: {
        type: "plugin.rpc.event",
        payload: { subscriptionId: progressId, event: { percent: 50 } },
      },
    },
  ]);
  await session.cleanup();
  expect(progress.state()).toEqual({ released: true, attachments: 1 });
  expect(session.delivery.registrationCount).toBe(0);
});

test("binary invocation uses the requesting source's capability, with JSON recovery on the other source", async () => {
  const calls: Parameters<PluginPort["invokePluginRpc"]>[] = [];
  const { session, connect, frames } = openSession({
    async invokePluginRpc(...args) {
      calls.push(args);
      return args[1] === "thumbnail" ? Uint8Array.of(0, 128, 255) : { width: 64 };
    },
  });
  const text = connect("text", false);
  const binary = connect("binary");
  const request = {
    type: "plugin.rpc.invoke.request",
    requestId: "read",
    pluginId: "preview",
    method: "thumbnail",
    input: { page: 2 },
  } satisfies SessionInboundMessage;
  await session.handleMessage(request, text);
  await session.handleMessage(request, binary);
  await session.handleMessage({ ...request, requestId: "retry", method: "dimensions" }, text);
  expect(calls).toEqual([
    ["preview", "thumbnail", { page: 2 }],
    ["preview", "thumbnail", { page: 2 }],
    ["preview", "dimensions", { page: 2 }],
  ]);
  expect(frames).toEqual([
    {
      source: text,
      message: {
        type: "rpc_error",
        payload: {
          requestId: "read",
          requestType: request.type,
          code: "handler_error",
          error:
            "Request failed: Update Paseo to receive the binary output of plugin RPC preview.thumbnail",
        },
      },
    },
    {
      source: binary,
      message: {
        opcode: PluginFrameOpcode.Output,
        requestId: "read",
        payload: Uint8Array.of(0, 128, 255),
      },
    },
    {
      source: text,
      message: {
        type: "plugin.rpc.invoke.response",
        payload: { requestId: "retry", output: { width: 64 } },
      },
    },
  ]);
});

async function openWorkspace(registryOptions?: RegistryOptions) {
  const fixture = openSession({}, false, registryOptions);
  const workspace = createPersistedWorkspaceRecord({
    workspaceId: "wks_drafts",
    projectId: null,
    kind: "directory",
    cwd: createTempDirSync("session-drafts-"),
    displayName: "Drafts",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    metadata: { owner: "design", review: { stage: "draft", round: 1 }, obsolete: true },
  });
  await fixture.workspaceRegistry.upsert(workspace);
  return { ...fixture, workspace };
}

test("a failed metadata write stays invisible; retry replaces top-level keys and respects each reader's projectless capability", async () => {
  let writable = true;
  const { session, connect, frames, workspace, reopenRegistry } = await openWorkspace({
    async writeRecords(path, records) {
      if (!writable) throw new Error("Workspace storage is read-only");
      await writeJsonFileAtomic(path, records);
    },
  });
  const { workspaceId } = workspace;
  const editor = { name: "editor" };
  session.updateClientCapabilities(
    {
      [CLIENT_CAPS.ownedSubscriptions]: true,
      [CLIENT_CAPS.projectlessWorkspaces]: true,
    },
    editor,
  );
  const olderReader = connect("project-only");
  const update = {
    type: "workspace.metadata.update.request",
    requestId: "edit",
    workspaceId,
    patch: { review: { stage: "ready" }, obsolete: null, approved: false },
  } satisfies SessionInboundMessage;
  const read = {
    type: "fetch_workspace_request",
    workspaceId,
    requestId: "read",
  } satisfies SessionInboundMessage;
  writable = false;
  await session.handleMessage(update, editor);
  await session.handleMessage(read, editor);
  expect(frames.splice(0)).toEqual([
    {
      source: editor,
      message: {
        type: "workspace.metadata.update.response",
        payload: {
          requestId: "edit",
          workspaceId,
          accepted: false,
          metadata: null,
          error: "Workspace storage is read-only",
        },
      },
    },
    {
      source: editor,
      message: {
        type: "fetch_workspace_response",
        payload: {
          requestId: "read",
          error: null,
          workspace: expect.objectContaining({
            id: workspaceId,
            projectId: null,
            metadata: workspace.metadata,
          }),
        },
      },
    },
  ]);
  expect(await reopenRegistry().get(workspaceId)).toEqual(workspace);

  writable = true;
  await session.handleMessage(
    { ...update, requestId: "missing", workspaceId: "wks_missing" },
    editor,
  );
  await session.handleMessage({ ...update, requestId: "retry" }, editor);
  await session.handleMessage(read, olderReader);
  await session.handleMessage(read, editor);
  const metadata = { owner: "design", review: { stage: "ready" }, approved: false };
  expect(frames).toEqual([
    {
      source: editor,
      message: {
        type: "workspace.metadata.update.response",
        payload: {
          requestId: "missing",
          workspaceId: "wks_missing",
          accepted: false,
          metadata: null,
          error: "Workspace not found",
        },
      },
    },
    {
      source: editor,
      message: {
        type: "workspace.metadata.update.response",
        payload: {
          requestId: "retry",
          workspaceId,
          accepted: true,
          metadata,
          error: null,
        },
      },
    },
    {
      source: olderReader,
      message: {
        type: "fetch_workspace_response",
        payload: {
          requestId: "read",
          error: null,
          workspace: null,
        },
      },
    },
    {
      source: editor,
      message: {
        type: "fetch_workspace_response",
        payload: {
          requestId: "read",
          error: null,
          workspace: expect.objectContaining({ id: workspaceId, projectId: null, metadata }),
        },
      },
    },
  ]);
  expect((await reopenRegistry().get(workspaceId))?.metadata).toEqual(metadata);
});

test("a label observer resumes from its last event after a disconnected rename and stops receiving changes on release", async () => {
  const { session, frames, connect, workspace, reopenRegistry } = await openWorkspace();
  const writer = connect("writer");
  const observer = connect("observer");
  const list = {
    type: "workspace.label.list.request",
    requestId: "watch",
    subscribe: {},
  } satisfies SessionInboundMessage;
  await session.handleMessage(list, observer);
  const snapshot = frames[0]?.message;
  if (
    !snapshot ||
    !("type" in snapshot) ||
    snapshot.type !== "workspace.label.list.response" ||
    !snapshot.payload.subscriptionId
  ) {
    throw new Error("Expected an owned workspace label snapshot");
  }
  const {
    subscriptionId,
    sync: { generation },
  } = snapshot.payload;
  const label = { name: "Review", color: "sky" } as const;
  const assign = {
    type: "workspace.label.assignment.set.request",
    requestId: "assign",
    workspaceId: workspace.workspaceId,
    label,
    assigned: true,
  } satisfies SessionInboundMessage;
  await session.handleMessage(
    { ...assign, requestId: "missing", workspaceId: "wks_missing" },
    writer,
  );
  await session.handleMessage(assign, writer);
  expect(frames.splice(0)).toEqual([
    {
      source: observer,
      message: {
        type: "workspace.label.list.response",
        payload: {
          requestId: "watch",
          subscriptionId,
          labels: [],
          sync: { generation, mode: "snapshot", headSeq: 0, removals: [] },
        },
      },
    },
    {
      source: writer,
      message: {
        type: "rpc_error",
        payload: {
          requestId: "missing",
          requestType: assign.type,
          code: "workspace_not_found",
          error: "Workspace not found",
        },
      },
    },
    {
      source: observer,
      message: {
        type: "workspace.label.update",
        payload: {
          subscriptionId,
          generation,
          seq: 1,
          kind: "upsert",
          label,
        },
      },
    },
    {
      source: writer,
      message: {
        type: "workspace.label.assignment.set.response",
        payload: {
          requestId: "assign",
          label,
          workspaceLabels: ["Review"],
        },
      },
    },
  ]);

  session.clearAgentTimelineSubscription(observer);
  expect(session.delivery.hasDemand("labels")).toBe(false);
  await session.handleMessage(
    {
      type: "workspace.label.update.request",
      requestId: "rename",
      name: "Review",
      newName: "Ready",
    },
    writer,
  );
  expect((await reopenRegistry().get(workspace.workspaceId))?.labels).toEqual(["Ready"]);
  const reconnected = connect("reconnected");
  await session.handleMessage({ ...list, sync: { generation, afterSeq: 1 } }, reconnected);
  const [resumedId] = session.delivery.subscriptionIds(reconnected, "labels");
  if (!resumedId) throw new Error("Expected a new label subscription after reconnect");
  expect(resumedId).not.toBe(subscriptionId);
  const renamed = { name: "Ready", color: "sky" };
  expect(frames.splice(0)).toEqual([
    {
      source: writer,
      message: {
        type: "workspace.label.update.response",
        payload: {
          requestId: "rename",
          label: renamed,
          affectedWorkspaceCount: 1,
        },
      },
    },
    {
      source: reconnected,
      message: {
        type: "workspace.label.list.response",
        payload: {
          requestId: "watch",
          subscriptionId: resumedId,
          labels: [renamed],
          sync: { generation, mode: "changes", headSeq: 2, removals: [{ name: "Review", seq: 2 }] },
        },
      },
    },
  ]);

  await session.handleMessage(
    { type: "workspace.label.delete.inspect.request", requestId: "inspect", name: "Ready" },
    writer,
  );
  await session.handleMessage(
    { type: "workspace.label.delete.request", requestId: "remove", name: "Ready" },
    writer,
  );
  await session.handleMessage(
    { type: "subscription.release.request", requestId: "stop", subscriptionId: resumedId },
    reconnected,
  );
  await session.handleMessage({ ...assign, requestId: "again" }, writer);
  expect(frames).toEqual([
    {
      source: writer,
      message: {
        type: "workspace.label.delete.inspect.response",
        payload: {
          requestId: "inspect",
          affectedWorkspaceCount: 1,
        },
      },
    },
    {
      source: reconnected,
      message: {
        type: "workspace.label.update",
        payload: {
          subscriptionId: resumedId,
          generation,
          seq: 3,
          kind: "remove",
          name: "Ready",
        },
      },
    },
    {
      source: writer,
      message: {
        type: "workspace.label.delete.response",
        payload: {
          requestId: "remove",
          affectedWorkspaceCount: 1,
        },
      },
    },
    {
      source: reconnected,
      message: {
        type: "subscription.release.response",
        payload: {
          requestId: "stop",
          subscriptionId: resumedId,
        },
      },
    },
    {
      source: writer,
      message: {
        type: "workspace.label.assignment.set.response",
        payload: {
          requestId: "again",
          label,
          workspaceLabels: ["Review"],
        },
      },
    },
  ]);
  expect(session.delivery.registrationCount).toBe(0);
  expect((await reopenRegistry().get(workspace.workspaceId))?.labels).toEqual(["Review"]);
});

const generation = "78c947ed-4c93-4ca4-b7e0-14b4fc0a4279";
const now = "2026-12-15T12:00:00.000Z";

// Only storage is in memory. Session owns the writes, directory sequencing and event routing.
function openDirectory(
  agents: Partial<
    Pick<
      SessionOptions,
      "agentStorage" | "agentManager" | "providerSnapshotManager" | "agentMessages"
    >
  > = {},
) {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date(now));
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const timestamps = {
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
  };
  const projects = new Map<string, ReturnType<typeof createPersistedProjectRecord>>();
  const workspaces = new Map<string, ReturnType<typeof createPersistedWorkspaceRecord>>();
  for (const projectId of ["studio", "library"]) {
    projects.set(
      projectId,
      createPersistedProjectRecord({
        projectId,
        kind: "non_git",
        rootPath: `/projects/${projectId}`,
        displayName: projectId,
        ...timestamps,
      }),
    );
  }
  for (const [workspaceId, projectId] of [
    ["design", "studio"],
    ["build", "studio"],
    ["docs", "library"],
  ] as const) {
    workspaces.set(
      workspaceId,
      createPersistedWorkspaceRecord({
        workspaceId,
        projectId,
        kind: "directory",
        displayName: workspaceId,
        cwd: `/projects/${projectId}/${workspaceId}`,
        background: workspaceId === "build",
        ...timestamps,
      }),
    );
  }
  const locked = new Set<string>();
  function assertWritable(id: string) {
    if (locked.has(id)) throw new Error(`Record locked: ${id}`);
  }
  const projectRegistry = createStub<ProjectRegistry>({
    get: async (id) => projects.get(id) ?? null,
    list: async () => [...projects.values()],
    async upsert(record) {
      assertWritable(record.projectId);
      projects.set(record.projectId, record);
    },
    async remove(id) {
      projects.delete(id);
    },
    subscribeToMutations: undefined,
  } satisfies Partial<ProjectRegistry>);
  const workspaceRegistry = createStub<WorkspaceRegistry>({
    get: async (id) => workspaces.get(id) ?? null,
    peekSync: (id) => workspaces.get(id) ?? null,
    listActive: async () => [...workspaces.values()].filter((w) => !w.archivedAt),
    listAll: async () => [...workspaces.values()],
    async update(id, change) {
      const before = workspaces.get(id);
      if (!before) return null;
      assertWritable(id);
      const updated = change(before);
      workspaces.set(id, updated);
      return updated;
    },
    async archive(id, archivedAt) {
      const record = workspaces.get(id);
      if (!record || record.archivedAt) return false;
      assertWritable(id);
      workspaces.set(id, { ...record, archivedAt, updatedAt: archivedAt });
      return true;
    },
    subscribeToMutations: undefined,
    isBroadcastDeferred: undefined,
    isPublicationDeferred: undefined,
  } satisfies Partial<WorkspaceRegistry>);
  const removedIcons: string[] = [];
  const fixture = startSession(
    {
      logger: pino({ level: "silent" }),
      paseoHome: "/virtual/session-directory",
      directorySync: new DirectorySyncService(generation),
      workspaceRegistry,
      projectRegistry,
      projectIconStore: createStub<ProjectIconStore>({
        getSnapshot: async () => ({ icon: null, revision: "no-icon" }),
        async removeCustomIcon(id) {
          removedIcons.push(id);
        },
      } satisfies Partial<ProjectIconStore>),
      agentStorage: createStub<AgentStorage>({
        onRecordChange: () => () => {},
        listByWorkspaces: async () => [],
        listByWorkspace: async () => [],
        lastUserMessageAtByWorkspace: async () => new Map<string, string>(),
      } satisfies Partial<AgentStorage>),
      ...agents,
    },
    false,
  );
  return { ...fixture, locked, removedIcons };
}

test("only a committed rename reaches the project observer and the same revision is available to a catching-up reader", async () => {
  const { session, frames, connect, locked } = openDirectory();
  const editor = connect("editor");
  const sidebar = connect("sidebar");
  await session.handleMessage(
    {
      type: "session.events.set_subscription.request",
      requestId: "watch",
      events: ["project.update"],
    },
    sidebar,
  );
  const [subscriptionId] = session.delivery.subscriptionIds(sidebar, "events");
  if (!subscriptionId) throw new Error("Expected project event subscription");
  const list = {
    type: "project.list.request",
    requestId: "projects",
    sync: {},
  } satisfies SessionInboundMessage;
  await session.handleMessage(list, sidebar);
  const studio = {
    projectId: "studio",
    projectRootPath: "/projects/studio",
    projectKind: "non_git",
    projectDisplayName: "studio",
    projectCustomName: null,
    projectCustomIconRevision: null,
    projectIconRevision: "no-icon",
  };
  const library = {
    ...studio,
    projectId: "library",
    projectRootPath: "/projects/library",
    projectDisplayName: "library",
  };
  expect(frames.splice(0)).toEqual([
    {
      source: sidebar,
      message: {
        type: "session.events.set_subscription.response",
        payload: { requestId: "watch", subscriptionId },
      },
    },
    {
      source: sidebar,
      message: {
        type: "project.list.response",
        payload: {
          requestId: "projects",
          projects: [
            { ...studio, syncSeq: 1 },
            { ...library, syncSeq: 2 },
          ],
          sync: { generation, headSeq: 2, mode: "snapshot", reason: "no_cursor", removals: [] },
        },
      },
    },
  ]);
  const rename = {
    type: "project.rename.request",
    requestId: "edit",
    projectId: "studio",
    customName: "  Design lab  ",
  } satisfies SessionInboundMessage;
  const changes = { ...list, sync: { generation, afterSeq: 2 } };
  locked.add("studio");
  await session.handleMessage(rename, editor);
  await session.handleMessage(changes, sidebar);
  expect(frames.splice(0)).toEqual([
    {
      source: editor,
      message: {
        type: "project.rename.response",
        payload: {
          requestId: "edit",
          projectId: "studio",
          accepted: false,
          customName: null,
          error: "Record locked: studio",
        },
      },
    },
    {
      source: sidebar,
      message: {
        type: "project.list.response",
        payload: {
          requestId: "projects",
          projects: [],
          sync: { generation, mode: "changes", headSeq: 2, removals: [] },
        },
      },
    },
  ]);
  locked.delete("studio");
  await session.handleMessage({ ...rename, requestId: "retry" }, editor);
  await session.handleMessage(changes, editor);
  const renamed = { ...studio, projectCustomName: "Design lab", projectDisplayName: "Design lab" };
  expect(frames.splice(0)).toEqual([
    {
      source: editor,
      message: {
        type: "project.rename.response",
        payload: {
          requestId: "retry",
          projectId: "studio",
          accepted: true,
          customName: "Design lab",
          error: null,
        },
      },
    },
    {
      source: sidebar,
      message: {
        type: "project.update",
        payload: { kind: "upsert", subscriptionId, generation, seq: 3, project: renamed },
      },
    },
    {
      source: editor,
      message: {
        type: "project.list.response",
        payload: {
          requestId: "projects",
          projects: [{ ...renamed, syncSeq: 3 }],
          sync: { generation, mode: "changes", headSeq: 3, removals: [] },
        },
      },
    },
  ]);
  await session.handleMessage(
    { type: "subscription.release.request", subscriptionId, requestId: "stop" },
    sidebar,
  );
  await session.handleMessage({ ...rename, requestId: "reset", customName: "   " }, editor);
  await session.handleMessage({ ...list, sync: { generation, afterSeq: 3 } }, sidebar);
  expect(frames).toEqual([
    {
      source: sidebar,
      message: {
        type: "subscription.release.response",
        payload: { subscriptionId, requestId: "stop" },
      },
    },
    {
      source: editor,
      message: {
        type: "project.rename.response",
        payload: {
          requestId: "reset",
          projectId: "studio",
          accepted: true,
          customName: null,
          error: null,
        },
      },
    },
    {
      source: sidebar,
      message: {
        type: "project.list.response",
        payload: {
          requestId: "projects",
          projects: [{ ...studio, syncSeq: 4 }],
          sync: { generation, mode: "changes", headSeq: 4, removals: [] },
        },
      },
    },
  ]);
});

test("workspace directory rejects filtered sync, coalesces successful title and pin writes, and resets a cursor across visibility scopes", async () => {
  const { session, frames, connect, locked } = openDirectory();
  const foreground = connect("foreground");
  const all = connect("all");
  const read = {
    type: "fetch_workspaces_request",
    requestId: "read",
    sync: {},
  } satisfies SessionInboundMessage;
  await session.handleMessage({ ...read, filter: { projectId: "studio" } }, foreground);
  await session.handleMessage(read, foreground);
  const page = {
    emptyProjects: [],
    pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
  };
  const design = {
    id: "design",
    projectId: "studio",
    title: null,
    name: "design",
    pinnedAt: null,
    background: false,
    syncSeq: 1,
  };
  const docs = {
    id: "docs",
    projectId: "library",
    title: null,
    name: "docs",
    pinnedAt: null,
    background: false,
    syncSeq: 3,
  };
  expect(frames.splice(0)).toEqual([
    {
      source: foreground,
      message: {
        type: "rpc_error",
        payload: {
          requestId: "read",
          requestType: read.type,
          code: "invalid_request",
          error: "Sequenced workspace directory reads do not support filters.",
        },
      },
    },
    {
      source: foreground,
      message: {
        type: "fetch_workspaces_response",
        payload: {
          requestId: "read",
          ...page,
          entries: [expect.objectContaining(design), expect.objectContaining(docs)],
          sync: { generation, mode: "snapshot", reason: "no_cursor", headSeq: 3, removals: [] },
        },
      },
    },
  ]);
  const title = {
    type: "workspace.title.set.request",
    workspaceId: "design",
    title: "  Draft  ",
    requestId: "title",
  } satisfies SessionInboundMessage;
  const pin = {
    type: "workspace.pin.set.request",
    workspaceId: "design",
    pinned: true,
    requestId: "pin",
  } satisfies SessionInboundMessage;
  const delta = { ...read, sync: { generation, afterSeq: 3 } };
  locked.add("design");
  await session.handleMessage(title, foreground);
  await session.handleMessage(pin, foreground);
  await session.handleMessage(delta, foreground);
  expect(frames.splice(0)).toEqual([
    {
      source: foreground,
      message: {
        type: "workspace.title.set.response",
        payload: {
          requestId: "title",
          workspaceId: "design",
          accepted: false,
          title: null,
          error: "Record locked: design",
        },
      },
    },
    {
      source: foreground,
      message: {
        type: "workspace.pin.set.response",
        payload: {
          requestId: "pin",
          workspaceId: "design",
          accepted: false,
          pinnedAt: null,
          error: "Record locked: design",
        },
      },
    },
    {
      source: foreground,
      message: {
        type: "fetch_workspaces_response",
        payload: {
          requestId: "read",
          ...page,
          entries: [],
          sync: { generation, mode: "changes", headSeq: 3, removals: [] },
        },
      },
    },
  ]);
  locked.delete("design");
  await session.handleMessage({ ...title, requestId: "retitle" }, foreground);
  await session.handleMessage({ ...pin, requestId: "repin" }, foreground);
  await session.handleMessage(delta, foreground);
  await session.handleMessage({ ...delta, includeBackground: true }, all);
  const edited = { ...design, title: "Draft", name: "Draft", pinnedAt: now, syncSeq: 4 };
  expect(frames).toEqual([
    {
      source: foreground,
      message: {
        type: "workspace.title.set.response",
        payload: {
          requestId: "retitle",
          workspaceId: "design",
          accepted: true,
          title: "Draft",
          error: null,
        },
      },
    },
    {
      source: foreground,
      message: {
        type: "workspace.pin.set.response",
        payload: {
          requestId: "repin",
          workspaceId: "design",
          accepted: true,
          pinnedAt: now,
          error: null,
        },
      },
    },
    {
      source: foreground,
      message: {
        type: "fetch_workspaces_response",
        payload: {
          requestId: "read",
          ...page,
          entries: [expect.objectContaining(edited)],
          sync: { generation, mode: "changes", headSeq: 4, removals: [] },
        },
      },
    },
    {
      source: all,
      message: {
        type: "fetch_workspaces_response",
        payload: {
          requestId: "read",
          ...page,
          entries: [
            expect.objectContaining({
              id: "build",
              projectId: "studio",
              background: true,
              syncSeq: 2,
            }),
            expect.objectContaining(docs),
            expect.objectContaining(edited),
          ],
          sync: {
            generation: `${generation}:background`,
            mode: "snapshot",
            reason: "generation_changed",
            headSeq: 4,
            removals: [],
          },
        },
      },
    },
  ]);
});

test("a partially removed project stays restorable until retry archives only the remaining workspace and retires the project", async () => {
  const { session, frames, connect, locked, removedIcons } = openDirectory();
  const editor = connect("editor");
  const history = connect("history");
  const list = {
    type: "project.list.request",
    requestId: "list",
    sync: {},
  } satisfies SessionInboundMessage;
  const archive = {
    type: "workspace.archive.list.request",
    requestId: "archive",
    limit: 10,
    includeBackground: true,
  } satisfies SessionInboundMessage;
  const remove = {
    type: "project.remove.request",
    projectId: "studio",
    requestId: "remove",
  } satisfies SessionInboundMessage;
  await session.handleMessage(list, history);
  expect(frames.splice(0)).toMatchObject([
    {
      source: history,
      message: {
        type: "project.list.response",
        payload: {
          requestId: "list",
          projects: [{ projectId: "studio" }, { projectId: "library" }],
          sync: { generation, headSeq: 2 },
        },
      },
    },
  ]);
  locked.add("build");
  await session.handleMessage(remove, editor);
  await session.handleMessage(archive, history);
  await session.handleMessage({ ...list, sync: { generation, afterSeq: 2 } }, history);
  expect(removedIcons).toEqual([]);
  expect(frames.splice(0)).toEqual([
    {
      source: editor,
      message: {
        type: "project.remove.response",
        payload: {
          requestId: "remove",
          projectId: "studio",
          accepted: false,
          removedWorkspaceIds: ["design"],
          error: "Record locked: build",
        },
      },
    },
    {
      source: history,
      message: {
        type: "workspace.archive.list.response",
        payload: {
          requestId: "archive",
          hasMore: false,
          workspaces: [
            {
              workspaceId: "design",
              projectId: "studio",
              projectName: "studio",
              name: "design",
              branch: null,
              archivedAt: now,
              agents: [],
            },
          ],
        },
      },
    },
    {
      source: history,
      message: {
        type: "project.list.response",
        payload: {
          requestId: "list",
          projects: [],
          sync: { generation, mode: "changes", headSeq: 2, removals: [] },
        },
      },
    },
  ]);
  locked.delete("build");
  await session.handleMessage({ ...remove, requestId: "retry" }, editor);
  await session.handleMessage(archive, history);
  await session.handleMessage({ ...list, sync: { generation, afterSeq: 2 } }, history);
  expect(removedIcons).toEqual(["studio"]);
  expect(frames.splice(0)).toEqual([
    {
      source: editor,
      message: {
        type: "project.remove.response",
        payload: {
          requestId: "retry",
          projectId: "studio",
          accepted: true,
          removedWorkspaceIds: ["build"],
          error: null,
        },
      },
    },
    {
      source: history,
      message: {
        type: "workspace.archive.list.response",
        payload: { requestId: "archive", hasMore: false, workspaces: [] },
      },
    },
    {
      source: history,
      message: {
        type: "project.list.response",
        payload: {
          requestId: "list",
          projects: [],
          sync: { generation, mode: "changes", headSeq: 3, removals: [{ id: "studio", seq: 3 }] },
        },
      },
    },
  ]);
  await session.handleMessage(
    { type: "fetch_workspaces_request", requestId: "remaining", includeBackground: true, sync: {} },
    history,
  );
  expect(frames).toMatchObject([
    {
      source: history,
      message: {
        type: "fetch_workspaces_response",
        payload: {
          requestId: "remaining",
          entries: [{ id: "docs", projectId: "library", name: "docs" }],
        },
      },
    },
  ]);
});

function storedAgent(
  id: string,
  workspaceId: string,
  title: string,
  overrides: Partial<StoredAgentRecord> = {},
): StoredAgentRecord {
  const project = workspaceId === "docs" ? "library" : "studio";
  return {
    id,
    workspaceId,
    title,
    provider: "codex",
    cwd: `/projects/${project}/${workspaceId}`,
    createdAt: "2026-11-02T00:00:00.000Z",
    updatedAt: "2026-11-03T00:00:00.000Z",
    labels: {},
    metadata: { source: "offline" },
    lastStatus: "closed",
    archivedAt: null,
    ...overrides,
  };
}

interface RosterOptions {
  manager?: Partial<AgentManager>;
  storage?: Partial<AgentStorage>;
  delivery?: SessionOptions["agentMessages"];
}

function openRoster(rows: StoredAgentRecord[], options: RosterOptions = {}) {
  const records = new Map(rows.map((row) => [row.id, row]));
  const subscribers = new Set<Parameters<AgentManager["subscribe"]>[0]>();
  const storage = createStub<AgentStorage>({
    get: async (id) => records.get(id) ?? null,
    listAll: async () => [...records.values()],
    listActive: async (filter) =>
      [...records.values()].filter((row) => filter?.includeArchived || !row.archivedAt),
    async listByWorkspaces(ids, filter) {
      const selected = new Set(ids);
      return [...records.values()].filter(
        (row) =>
          selected.has(row.workspaceId ?? "") && (filter?.includeArchived || !row.archivedAt),
      );
    },
    listByWorkspace: async (id) => [...records.values()].filter((row) => row.workspaceId === id),
    lastUserMessageAtByWorkspace: async () => new Map<string, string>(),
    onRecordChange: () => () => {},
    ...options.storage,
  } satisfies Partial<AgentStorage>);
  const manager = createStub<AgentManager>({
    listAgents: () => [],
    listProviderSubagentActivity: async () => [],
    getAgent: () => null,
    getRetiredInternalAgent: () => null,
    effectiveOptionsFor: (_provider, providerOptions) => providerOptions ?? {},
    getAgentBackgroundWorkSummary: () => undefined,
    getAgentWaitingOn: () => 0,
    getAgentLocalWaitingOn: () => 0,
    getLastAssistantMessage: async (id) => `Last reply: ${id}`,
    waitForProviderSwitchUnlessAborted: async () => {},
    subscribe(listener) {
      subscribers.add(listener);
      return () => {
        subscribers.delete(listener);
      };
    },
    ...options.manager,
  } satisfies Partial<AgentManager>);
  const providers = createStub<SessionOptions["providerSnapshotManager"]>({
    listRegisteredProviderIds: () => ["codex"],
  } satisfies Pick<SessionOptions["providerSnapshotManager"], "listRegisteredProviderIds">);
  const dispatches: string[][] = [];
  const delivery =
    options.delivery ??
    createAgentMessageDelivery({
      store: createMemoryAgentMessageQueueStore(),
      isRunning: () => true,
      dispatch: async (batch) => {
        dispatches.push([...batch.messageIds]);
        return "turn_started";
      },
      onError(error) {
        throw error;
      },
    });
  onTestFinished(async () => {
    await delivery.close();
  });
  const fixture = openDirectory({
    agentStorage: storage,
    agentManager: manager,
    agentMessages: delivery,
    providerSnapshotManager: providers,
  });
  function take(source: object) {
    const replies = fixture.frames.splice(0);
    expect(replies.map((frame) => frame.source)).toEqual([source]);
    const message = replies[0]?.message;
    if (!message || !("type" in message)) throw new Error("Expected a JSON reply");
    return message;
  }
  async function rpc(source: object, request: SessionInboundMessage) {
    await fixture.session.handleMessage(request, source);
    return take(source);
  }
  return { ...fixture, records, subscribers, delivery, dispatches, rpc, take };
}

test("agent history stays scoped to visible workspaces, paginates deterministically, and recovers after an invalid cursor", async () => {
  const fixture = openRoster([
    storedAgent("agent-alpha", "design", "Alpha work", {
      requiresAttention: true,
      attentionReason: "finished",
    }),
    storedAgent("agent-beta", "design", "Beta work", {
      archivedAt: "2026-11-04T00:00:00.000Z",
      provider: "claude",
    }),
    storedAgent("agent-docs", "docs", "Documentation"),
    storedAgent("agent-hidden", "build", "Background work", { background: true }),
    storedAgent("agent-internal", "design", "Internal work", { internal: true }),
  ]);
  const source = fixture.connect("history");
  await fixture.session.handleMessage(
    {
      type: "fetch_agent_history_request",
      requestId: "history",
      search: "work",
      page: { limit: 1 },
    },
    source,
  );
  const response = fixture.take(source);
  if (!response || response.type !== "fetch_agent_history_response")
    throw new Error("Missing history response");
  expect(response.payload.entries).toHaveLength(1);
  expect(response.payload.entries[0]?.agent.title).toBe("Alpha work");
  expect(response.payload.pageInfo.hasMore).toBe(true);
  const cursor = response.payload.pageInfo.nextCursor;
  if (!cursor) throw new Error("Expected a second history page");
  expect(
    await fixture.rpc(source, {
      type: "fetch_agent_history_request",
      requestId: "next",
      search: "work",
      page: { limit: 1, cursor },
    }),
  ).toMatchObject({
    type: "fetch_agent_history_response",
    payload: {
      requestId: "next",
      entries: [
        {
          agent: {
            id: "agent-beta",
            title: "Beta work",
            providerUnavailable: true,
            archivedAt: "2026-11-04T00:00:00.000Z",
          },
          project: { projectKey: "studio", workspaceName: "design" },
        },
      ],
      pageInfo: { prevCursor: cursor, nextCursor: null, hasMore: false },
    },
  });
  await fixture.session.handleMessage(
    {
      type: "fetch_agent_history_request",
      requestId: "invalid",
      page: { limit: 1, cursor: "not-a-cursor" },
    },
    source,
  );
  expect(fixture.frames.splice(0)).toEqual([
    {
      source,
      message: {
        type: "rpc_error",
        payload: {
          requestId: "invalid",
          requestType: "fetch_agent_history_request",
          code: "invalid_cursor",
          error: "Invalid fetch_agents cursor",
        },
      },
    },
  ]);
  await fixture.session.handleMessage(
    {
      type: "fetch_agents_request",
      requestId: "active",
      scope: "active",
      filter: { workspaceId: "design", includeArchived: false },
    },
    source,
  );
  const active = fixture.take(source);
  if (!active || active.type !== "fetch_agents_response")
    throw new Error("Missing active agent response");
  expect(active.payload.entries.map((entry) => entry.agent.id)).toEqual(["agent-alpha"]);
  await fixture.session.handleMessage(
    { type: "fetch_agent_request", requestId: "archived", agentId: "agent-beta" },
    source,
  );
  expect(fixture.frames.splice(0)).toEqual([
    {
      source,
      message: {
        type: "fetch_agent_response",
        payload: {
          requestId: "archived",
          agent: expect.objectContaining({
            id: "agent-beta",
            archivedAt: "2026-11-04T00:00:00.000Z",
          }),
          project: expect.objectContaining({ projectKey: "studio" }),
          error: null,
        },
      },
    },
  ]);
});

test("queue RPCs withdraw once, distinguish missing items, then promote the remaining message without leaking another agent's queue", async () => {
  const fixture = openRoster([storedAgent("agent-alpha", "design", "Alpha work")]);
  const { delivery: agentMessages, dispatches } = fixture;
  const source = fixture.connect("queue");
  const first = await agentMessages.enqueue({
    recipientId: "agent-alpha",
    messageId: "queued-1",
    text: "first",
    activeTurnBehavior: "queue",
  });
  const second = await agentMessages.enqueue({
    recipientId: "agent-alpha",
    messageId: "queued-2",
    text: "second",
    activeTurnBehavior: "queue",
  });
  const withdrawn = expect(first.dispatched).rejects.toMatchObject({
    name: "AbortError",
    reason: "withdrawn",
  });
  expect(first.messageId).toBe("queued-1");
  expect(second.messageId).toBe("queued-2");
  await fixture.session.handleMessage(
    {
      type: "agent.queue.withdraw.request",
      requestId: "withdraw",
      agentId: "agent-alpha",
      messageId: "queued-1",
    },
    source,
  );
  expect(fixture.frames.splice(0)).toEqual([
    {
      source,
      message: {
        type: "agent.queue.withdraw.response",
        payload: {
          requestId: "withdraw",
          agentId: "agent-alpha",
          messageId: "queued-1",
          withdrawn: true,
          item: expect.objectContaining({ id: "queued-1", text: "first" }),
          reason: null,
          error: null,
        },
      },
    },
  ]);
  await fixture.session.handleMessage(
    {
      type: "agent.queue.withdraw.request",
      requestId: "again",
      agentId: "agent-alpha",
      messageId: "queued-1",
    },
    source,
  );
  expect(fixture.frames.splice(0)).toEqual([
    {
      source,
      message: {
        type: "agent.queue.withdraw.response",
        payload: {
          requestId: "again",
          agentId: "agent-alpha",
          messageId: "queued-1",
          withdrawn: false,
          item: null,
          reason: "not_found",
          error: null,
        },
      },
    },
  ]);
  await fixture.session.handleMessage(
    {
      type: "agent.queue.promote.request",
      requestId: "promote",
      agentId: "agent-alpha",
      messageId: "queued-2",
      activeTurnBehavior: "interrupt",
    },
    source,
  );
  expect(fixture.frames.splice(0)).toEqual([
    {
      source,
      message: {
        type: "agent.queue.promote.response",
        payload: {
          requestId: "promote",
          agentId: "agent-alpha",
          messageId: "queued-2",
          promoted: true,
          dispatchedIds: ["queued-2"],
          reason: null,
          error: null,
        },
      },
    },
  ]);
  await withdrawn;
  await expect(second.dispatched).resolves.toBe("turn_started");
  expect(dispatches).toEqual([["queued-2"]]);
  await fixture.session.handleMessage(
    { type: "agent.queue.sync.request", requestId: "other", args: { agentId: "other-agent" } },
    source,
  );
  expect(fixture.frames.splice(0)).toEqual([
    {
      source,
      message: {
        type: "agent.queue.sync.response",
        payload: { requestId: "other", error: "Unknown agent 'other-agent'" },
      },
    },
  ]);
});

function gate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function subscriptionFor(session: Session, source: object, family: string) {
  const ids = session.delivery.subscriptionIds(source, family);
  if (ids.length !== 1 || !ids[0])
    throw new Error(`Expected one ${family} subscription, got ${ids.length}`);
  return ids[0];
}

test("a workspace attention batch reports partial progress; retry skips cleared and permission-blocked agents", async () => {
  const alpha = storedAgent("alpha", "design", "Main", {
    requiresAttention: true,
    attentionReason: "finished",
  });
  const beta = storedAgent("beta", "design", "Build report", {
    requiresAttention: true,
    attentionReason: "error",
  });
  const waiting = storedAgent("waiting", "design", "Needs approval", {
    requiresAttention: true,
    attentionReason: "permission",
  });
  const docs = storedAgent("manual", "docs", "Manual", {
    requiresAttention: true,
    attentionReason: "finished",
  });
  const records = [alpha, beta, waiting, docs];
  const cleared: string[] = [];
  let readable = false;
  let blocked = true;
  const { rpc, connect } = openRoster(records, {
    storage: {
      async listByWorkspaces(ids) {
        if (!readable) throw new Error("Agent index unavailable");
        const selected = new Set(ids);
        return records.filter((row) => selected.has(row.workspaceId ?? ""));
      },
    },
    manager: {
      async clearAgentAttention(id) {
        if (id === beta.id && blocked) throw new Error("Build report busy");
        const row = records.find((candidate) => candidate.id === id);
        if (!row) throw new Error(`Unexpected clear: ${id}`);
        cleared.push(id);
        row.requiresAttention = false;
        row.attentionReason = null;
      },
    },
  });
  const source = connect("inbox");
  const batch = {
    type: "workspace.clear_attention.request",
    workspaceId: ["design", "docs"],
    requestId: "clear",
  } satisfies SessionInboundMessage;
  expect(await rpc(source, batch)).toEqual({
    type: "workspace.clear_attention.response",
    payload: {
      requestId: "clear",
      workspaceId: batch.workspaceId,
      success: false,
      error: "Agent index unavailable",
      clearedAgentIds: [],
      results: batch.workspaceId.map((workspaceId) => ({
        workspaceId,
        clearedAgentIds: [],
        success: false,
        error: "Agent index unavailable",
      })),
    },
  });
  expect(cleared).toEqual([]);
  readable = true;
  expect(
    await rpc(source, {
      ...batch,
      workspaceId: ["design", "missing", "docs"],
      requestId: "partial",
    }),
  ).toEqual({
    type: "workspace.clear_attention.response",
    payload: {
      requestId: "partial",
      workspaceId: ["design", "missing", "docs"],
      success: false,
      error: "Build report busy; Workspace not found: missing",
      clearedAgentIds: ["alpha", "manual"],
      results: [
        {
          workspaceId: "design",
          clearedAgentIds: ["alpha"],
          success: false,
          error: "Build report busy",
        },
        {
          workspaceId: "missing",
          clearedAgentIds: [],
          success: false,
          error: "Workspace not found: missing",
        },
        { workspaceId: "docs", clearedAgentIds: ["manual"], success: true, error: null },
      ],
    },
  });
  blocked = false;
  expect(await rpc(source, { ...batch, requestId: "retry" })).toEqual({
    type: "workspace.clear_attention.response",
    payload: {
      requestId: "retry",
      workspaceId: batch.workspaceId,
      success: true,
      error: null,
      clearedAgentIds: ["beta"],
      results: [
        { workspaceId: "design", clearedAgentIds: ["beta"], success: true, error: null },
        { workspaceId: "docs", clearedAgentIds: [], success: true, error: null },
      ],
    },
  });
  expect(cleared).toEqual(["alpha", "manual", "beta"]);
  expect(
    await rpc(source, { type: "fetch_agent_request", agentId: "waiting", requestId: "inspect" }),
  ).toMatchObject({
    type: "fetch_agent_response",
    payload: {
      requestId: "inspect",
      agent: { id: "waiting", requiresAttention: true, attentionReason: "permission" },
      error: null,
    },
  });
});

test("mark unread selects the newest eligible root; clearing the stored agent makes it eligible again", async () => {
  const older = storedAgent("older", "design", "First");
  const newer = storedAgent("newer", "design", "Second", {
    updatedAt: "2026-11-05T00:00:00.000Z",
    lastStatus: "error",
  });
  const child = storedAgent("child", "design", "Helper", {
    updatedAt: now,
    labels: { "paseo.parent-agent-id": "older" },
  });
  const worker = storedAgent("worker", "design", "Worker", { updatedAt: now, background: true });
  const rows = [older, newer, child, worker];
  const marked: string[] = [];
  const { connect, rpc } = openRoster(rows, {
    manager: {
      async markAgentUnread(id) {
        const row = rows.find((candidate) => candidate.id === id);
        if (!row) throw new Error(`Unexpected agent ${id}`);
        row.requiresAttention = true;
        marked.push(id);
      },
      async clearAgentAttention(id) {
        if (id !== newer.id) throw new Error("Wrong agent");
        newer.requiresAttention = false;
      },
    },
  });
  const source = connect("sidebar");
  const request = {
    type: "workspace.mark_unread.request",
    workspaceId: "design",
    requestId: "mark",
  } satisfies SessionInboundMessage;
  const markedResponse = (markedAgentId: string) => ({
    type: "workspace.mark_unread.response",
    payload: {
      requestId: "mark",
      workspaceId: "design",
      markedAgentId,
      success: true,
      error: null,
    },
  });
  expect(await rpc(source, request)).toEqual(markedResponse(newer.id));
  expect(await rpc(source, request)).toEqual(markedResponse(older.id));
  expect(await rpc(source, request)).toEqual({
    type: "workspace.mark_unread.response",
    payload: {
      requestId: "mark",
      workspaceId: "design",
      markedAgentId: null,
      success: false,
      error: "Workspace has no read agent to mark unread: design",
    },
  });
  expect(
    await rpc(source, { type: "clear_agent_attention", agentId: newer.id, requestId: "read" }),
  ).toEqual({
    type: "clear_agent_attention_response",
    payload: { requestId: "read", agentId: newer.id, agents: [] },
  });
  expect(await rpc(source, request)).toEqual(markedResponse(newer.id));
  expect(marked).toEqual(["newer", "older", "newer"]);
});

test("background inventory is re-read on events, a failed stop can be retried, and release silences only the observer", async () => {
  const agentId = "reporter";
  const inventory = new AgentBackgroundWorkStore();
  const key = { agentId, namespace: "heartbeat", id: "daily" } as const;
  const { session, connect, subscribers, rpc, frames } = openRoster(
    [storedAgent(agentId, "design", "Reporter")],
    {
      manager: {
        getAgentBackgroundWorkSummary: (id) => inventory.summary(id),
        listAgentBackgroundWork: (id) => inventory.list(id),
        stopAgentBackgroundWork: ({ agentId: id, itemId, stopToken }) =>
          inventory.stopDaemon(id, itemId, stopToken),
      },
    },
  );
  const reader = connect("inspector");
  const observer = connect("events");
  const list = {
    type: "agent.background_work.list.request",
    agentId,
    requestId: "read",
  } satisfies SessionInboundMessage;
  expect(await rpc(reader, list)).toEqual({
    type: "agent.background_work.list.response",
    payload: {
      requestId: "read",
      agentId,
      items: [],
      error: "Background work inventory is unavailable",
    },
  });
  const watching = await rpc(observer, {
    type: "session.events.set_subscription.request",
    events: ["agent.background_work.update"],
    requestId: "watch",
  });
  const subscriptionId = subscriptionFor(session, observer, "events");
  expect(watching).toEqual({
    type: "session.events.set_subscription.response",
    payload: { requestId: "watch", subscriptionId },
  });
  expect(subscribers.size).toBe(1);
  inventory.apply(agentId, [], now);
  let attempts = 0;
  inventory.setDaemonBackgroundWork({
    ...key,
    startedAt: now,
    kind: "heartbeat",
    description: "Daily report",
    async stop() {
      attempts++;
      if (attempts === 1) throw new Error("Report still saving");
      inventory.removeDaemonBackgroundWork(key);
    },
  });
  const [item] = inventory.list(agentId);
  if (!item?.stopToken) throw new Error("Missing heartbeat handle");
  const expected = {
    id: "heartbeat:daily",
    kind: "heartbeat",
    description: "Daily report",
    startedAt: now,
    canStop: true,
    stopToken: item.stopToken,
  };
  const publish = async () => {
    for (const listener of subscribers) listener({ type: "background_work", agentId, items: [] });
    await setImmediate();
  };
  await publish();
  expect(frames.splice(0)).toEqual([
    {
      source: observer,
      message: {
        type: "agent.background_work.update",
        payload: { subscriptionId, agentId, items: [expected] },
      },
    },
  ]);
  expect(await rpc(reader, list)).toEqual({
    type: "agent.background_work.list.response",
    payload: { requestId: "read", agentId, items: [expected], error: null },
  });
  const stop = {
    type: "agent.background_work.stop.request",
    requestId: "stop",
    agentId,
    itemId: item.id,
    stopToken: item.stopToken,
  } satisfies SessionInboundMessage;
  expect(await rpc(reader, stop)).toEqual({
    type: "agent.background_work.stop.response",
    payload: { requestId: "stop", agentId, itemId: item.id, error: "Report still saving" },
  });
  expect(await rpc(reader, { ...stop, requestId: "retry" })).toEqual({
    type: "agent.background_work.stop.response",
    payload: { requestId: "retry", agentId, itemId: item.id, error: null },
  });
  await publish();
  expect(frames.splice(0)).toEqual([
    {
      source: observer,
      message: {
        type: "agent.background_work.update",
        payload: { subscriptionId, agentId, items: [] },
      },
    },
  ]);
  expect(
    await rpc(observer, {
      type: "subscription.release.request",
      subscriptionId,
      requestId: "release",
    }),
  ).toEqual({
    type: "subscription.release.response",
    payload: { requestId: "release", subscriptionId },
  });
  expect(subscribers.size).toBe(0);
  expect(attempts).toBe(2);
  expect(await rpc(reader, list)).toEqual({
    type: "agent.background_work.list.response",
    payload: { requestId: "read", agentId, items: [], error: null },
  });
});

test("batch close settles out of order, reports per-agent failures, and only the failed agent needs retry before restore", async () => {
  const alpha = storedAgent("alpha", "design", "Alpha");
  const beta = storedAgent("beta", "design", "Beta");
  const gamma = storedAgent("gamma", "docs", "Gamma");
  const rows = [alpha, beta, gamma];
  const started: string[] = [];
  const entered = gate<void>();
  const resume = gate<void>();
  let blocked = true;
  const restored: string[] = [];
  const { rpc, connect, frames } = openRoster(rows, {
    manager: {
      async archiveAgentForClient(id) {
        started.push(id);
        if (id === alpha.id) await resume.promise;
        if (id === beta.id && blocked) throw new Error("Snapshot busy");
        if (id === gamma.id) entered.resolve();
        const row = rows.find((candidate) => candidate.id === id);
        if (!row) throw new Error("Unknown record");
        row.archivedAt = now;
        return { archivedAt: now };
      },
      async unarchiveSnapshot(id) {
        if (id !== beta.id) throw new Error("Unexpected restore");
        beta.archivedAt = null;
        return true;
      },
      notifyAgentState(id) {
        restored.push(id);
      },
    },
  });
  const caller = connect("tabs");
  const batch = rpc(caller, {
    type: "close_items_request",
    requestId: "close",
    agentIds: ["alpha", "beta", "gamma"],
    terminalIds: ["closed-terminal"],
  });
  await entered.promise;
  expect(started).toEqual(["alpha", "beta", "gamma"]);
  expect(frames).toEqual([]);
  resume.resolve();
  expect(await batch).toEqual({
    type: "close_items_response",
    payload: {
      requestId: "close",
      agents: [
        { agentId: "alpha", archivedAt: now },
        { agentId: "gamma", archivedAt: now },
      ],
      failedAgents: [{ agentId: "beta", error: "Snapshot busy" }],
      terminals: [{ terminalId: "closed-terminal", success: false }],
    },
  });
  blocked = false;
  expect(
    await rpc(caller, { type: "archive_agent_request", agentId: "beta", requestId: "retry" }),
  ).toEqual({
    type: "agent_archived",
    payload: { agentId: "beta", archivedAt: now, requestId: "retry" },
  });
  expect(started).toEqual(["alpha", "beta", "gamma", "beta"]);
  expect(
    await rpc(caller, { type: "agent.unarchive.request", agentId: "gone", requestId: "missing" }),
  ).toEqual({
    type: "agent.unarchive.response",
    payload: { requestId: "missing", agentId: "gone", error: "Unknown agent 'gone'" },
  });
  expect(
    await rpc(caller, { type: "agent.unarchive.request", agentId: "beta", requestId: "restore" }),
  ).toEqual({
    type: "agent.unarchive.response",
    payload: { requestId: "restore", agentId: "beta", error: null },
  });
  expect(restored).toEqual(["beta"]);
  expect(
    await rpc(caller, {
      type: "fetch_agents_request",
      scope: "active",
      requestId: "check",
      sort: [{ key: "title", direction: "asc" }],
    }),
  ).toMatchObject({
    type: "fetch_agents_response",
    payload: {
      requestId: "check",
      entries: [{ agent: { id: "beta", archivedAt: null } }],
      pageInfo: { totalCount: 1, hasMore: false },
    },
  });
});

test("delete drains pending writes before history; failure releases both guards and preserves a retryable record", async () => {
  const row = storedAgent("report", "design", "Report");
  const order: string[] = [];
  const flushed = gate<void>();
  const entered = gate<void>();
  let busy = true;
  const removed: Parameters<AgentManager["notifyAgentRemoved"]>[0][] = [];
  const { rpc, connect, frames, records } = openRoster([row], {
    manager: {
      capturePreClosureActiveState: () => ({ wasActive: false, hasQueuedMessageFrom: () => false }),
      beginAgentArchive(id) {
        order.push(`hold:${id}`);
        return () => {
          order.push(`release:${id}`);
        };
      },
      async closeAgent(id) {
        order.push(`close:${id}`);
        if (busy) throw new Error("Already closed");
      },
      async flush() {
        order.push("flush");
        entered.resolve();
        await flushed.promise;
      },
      async deleteAgentState(id) {
        order.push(`history:${id}`);
        if (busy) throw new Error("History busy");
      },
      async notifyAgentRemoved(agent) {
        removed.push(agent);
        order.push(`notify:${agent.id}`);
      },
    },
    storage: {
      beginDelete(id) {
        order.push(`fence:${id}`);
      },
      abandonDelete(id) {
        order.push(`abandon:${id}`);
      },
      async remove(id) {
        records.delete(id);
        order.push(`remove:${id}`);
      },
    },
  });
  const source = connect("delete");
  const request = {
    type: "delete_agent_request",
    agentId: row.id,
    requestId: "delete",
  } satisfies SessionInboundMessage;
  const first = rpc(source, request);
  await entered.promise;
  expect(frames).toEqual([]);
  expect(order).toEqual(["hold:report", "fence:report", "close:report", "flush"]);
  flushed.resolve();
  expect(await first).toEqual({
    type: "rpc_error",
    payload: {
      requestId: "delete",
      requestType: "delete_agent_request",
      code: "handler_error",
      error: "Request failed: History busy",
    },
  });
  expect(order.splice(0)).toEqual([
    "hold:report",
    "fence:report",
    "close:report",
    "flush",
    "history:report",
    "abandon:report",
    "release:report",
  ]);
  expect(removed).toEqual([]);
  const read = {
    type: "fetch_agent_request",
    agentId: row.id,
    requestId: "read",
  } satisfies SessionInboundMessage;
  expect(await rpc(source, read)).toMatchObject({
    type: "fetch_agent_response",
    payload: { requestId: "read", agent: { id: row.id, title: "Report" }, error: null },
  });
  busy = false;
  expect(await rpc(source, { ...request, requestId: "retry" })).toEqual({
    type: "agent_deleted",
    payload: { agentId: row.id, requestId: "retry" },
  });
  expect(order).toEqual([
    "hold:report",
    "fence:report",
    "close:report",
    "flush",
    "history:report",
    "remove:report",
    "notify:report",
    "release:report",
  ]);
  expect(removed).toEqual([{ id: row.id, workspaceId: "design", title: "Report" }]);
  expect(await rpc(source, read)).toEqual({
    type: "fetch_agent_response",
    payload: { requestId: "read", agent: null, project: null, error: null },
  });
});

test("stored timeline paging recovers after a failed read and projects plugin details only for capable readers", async () => {
  const timeline = new AgentTimeline();
  onTestFinished(() => timeline.close());
  const agentId = "writer";
  const scope = { agentId };
  const plugin = {
    type: "plugin",
    id: "review-1",
    pluginId: "review",
    kind: "summary",
    version: 1,
    data: { files: 2 },
  } as const;
  const prompt = {
    type: "user_message",
    text: "Review   the\nfiles",
    messageId: "prompt-1",
  } as const;
  const answer = {
    type: "assistant_message",
    text: "Review **complete**. Review passed.",
  } as const;
  await timeline.create(scope, {
    epoch: "v1",
    timestamp: now,
    entries: [{ item: prompt }, { item: answer }, { item: plugin }],
  });
  let online = false;
  const { connect, session, rpc } = openRoster([storedAgent(agentId, "design", "Writer")], {
    manager: {
      reconcilePendingProviderSwitch: async () => {},
      hasStoredHistory: async (id) => Boolean(await timeline.describe({ agentId: id })),
      async fetchTimeline(id, options) {
        if (!online) throw new Error("Timeline busy");
        return timeline.fetch({ agentId: id }, options);
      },
      getTimelineRows: (id) => timeline.readRows({ agentId: id }),
      getTimelinePrompts: (id) => timeline.readPrompts({ agentId: id }),
    },
  });
  const basic = connect("plain");
  const rich = { name: "rich" };
  session.updateClientCapabilities(
    {
      [CLIENT_CAPS.ownedSubscriptions]: true,
      [CLIENT_CAPS.pluginTimelineItems]: true,
      [CLIENT_CAPS.timelineRewindOperations]: true,
    },
    rich,
  );
  const read = {
    type: "fetch_agent_timeline_request",
    agentId,
    requestId: "read",
    mergeWindow: true,
    limit: 0,
  } satisfies SessionInboundMessage;
  expect(await rpc(rich, read)).toEqual({
    type: "fetch_agent_timeline_response",
    payload: {
      requestId: "read",
      agentId,
      agent: null,
      direction: "tail",
      projection: "projected",
      epoch: "",
      reset: false,
      staleCursor: false,
      gap: false,
      window: { minSeq: 0, maxSeq: 0, nextSeq: 0 },
      startCursor: null,
      endCursor: null,
      hasOlder: false,
      hasNewer: false,
      mergeWindow: true,
      entries: [],
      error: "Timeline busy",
    },
  });
  online = true;
  const visible = [
    { seqStart: 1, seqEnd: 1, item: prompt },
    { seqStart: 2, seqEnd: 2, item: answer },
  ];
  const page = {
    requestId: "read",
    agentId,
    agent: { id: agentId, title: "Writer", status: "closed" },
    direction: "tail",
    projection: "projected",
    epoch: "v1",
    mergeWindow: true,
    startCursor: { epoch: "v1", seq: 1 },
    endCursor: { epoch: "v1", seq: 3 },
    hasOlder: false,
    hasNewer: false,
    error: null,
  };
  expect(await rpc(basic, read)).toMatchObject({
    type: "fetch_agent_timeline_response",
    payload: { ...page, entries: visible },
  });
  expect(await rpc(rich, read)).toMatchObject({
    type: "fetch_agent_timeline_response",
    payload: {
      ...page,
      entries: [...visible, { seqStart: 3, seqEnd: 3, item: plugin }],
      retirements: [],
    },
  });
  const detail = {
    type: "agent.timeline.get_item_detail.request",
    agentId,
    requestId: "detail",
    cursor: page.endCursor,
  } satisfies SessionInboundMessage;
  expect(await rpc(basic, detail)).toEqual({
    type: "agent.timeline.get_item_detail.response",
    payload: {
      requestId: "detail",
      agentId,
      epoch: "v1",
      entry: null,
      staleCursor: false,
      error: "Timeline item is not supported by this client",
    },
  });
  expect(await rpc(rich, detail)).toMatchObject({
    type: "agent.timeline.get_item_detail.response",
    payload: {
      requestId: "detail",
      agentId,
      epoch: "v1",
      entry: { seqStart: 3, seqEnd: 3, item: plugin, provider: "codex" },
      staleCursor: false,
      error: null,
    },
  });
  expect(await rpc(rich, { ...detail, cursor: { epoch: "before", seq: 3 } })).toEqual({
    type: "agent.timeline.get_item_detail.response",
    payload: {
      requestId: "detail",
      agentId,
      epoch: "v1",
      entry: null,
      staleCursor: true,
      error: null,
    },
  });
  expect(
    await rpc(rich, { type: "agent.timeline.list_prompts.request", agentId, requestId: "prompts" }),
  ).toEqual({
    type: "agent.timeline.list_prompts.response",
    payload: {
      requestId: "prompts",
      agentId,
      epoch: "v1",
      prompts: [{ seq: 1, timestamp: now, preview: "Review the files" }],
      error: null,
    },
  });
  const search = {
    type: "agent.timeline.search.request",
    agentId,
    requestId: "search",
    query: "review",
  } satisfies SessionInboundMessage;
  expect(await rpc(basic, search)).toEqual({
    type: "agent.timeline.search.response",
    payload: {
      requestId: "search",
      agentId,
      epoch: "v1",
      locations: [
        { seq: 1, role: "user", count: 1 },
        { seq: 2, role: "assistant", count: 2 },
      ],
      nextCursor: null,
      error: null,
    },
  });
  await timeline.create(scope, {
    epoch: "v2",
    timestamp: now,
    entries: [{ item: { type: "user_message", text: "Replacement" } }],
  });
  expect(await rpc(rich, { ...read, cursor: page.endCursor })).toMatchObject({
    type: "fetch_agent_timeline_response",
    payload: {
      requestId: "read",
      agentId,
      epoch: "v2",
      reset: true,
      staleCursor: true,
      direction: "after",
      entries: [{ seqStart: 1, item: { type: "user_message", text: "Replacement" } }],
      error: null,
    },
  });
});

test("a timeline search crossing a replacement epoch discards obsolete hits and retries on the new history", async () => {
  const timeline = new AgentTimeline();
  onTestFinished(() => timeline.close());
  const agentId = "indexer";
  const scope = { agentId };
  await timeline.create(scope, {
    epoch: "archive",
    timestamp: now,
    entries: [{ item: { type: "user_message", text: "match" } }],
  });
  let replace = true;
  const { rpc, connect } = openRoster([storedAgent(agentId, "docs", "Indexer")], {
    manager: {
      reconcilePendingProviderSwitch: async () => {},
      hasStoredHistory: async () => true,
      getTimelineRows: (id) => timeline.readRows({ agentId: id }),
      async fetchTimeline(id, options) {
        const page = await timeline.fetch({ agentId: id }, options);
        if (replace) {
          replace = false;
          await timeline.create(scope, {
            epoch: "current",
            timestamp: now,
            entries: [{ item: { type: "assistant_message", text: "Match and match" } }],
          });
        }
        return page;
      },
    },
  });
  const source = connect("search");
  const request = {
    type: "agent.timeline.search.request",
    agentId,
    query: "match",
    requestId: "find",
  } satisfies SessionInboundMessage;
  expect(await rpc(source, request)).toEqual({
    type: "agent.timeline.search.response",
    payload: {
      requestId: "find",
      agentId,
      epoch: "",
      locations: [],
      nextCursor: null,
      error: "History changed; search again",
    },
  });
  expect(await rpc(source, { ...request, requestId: "retry" })).toEqual({
    type: "agent.timeline.search.response",
    payload: {
      requestId: "retry",
      agentId,
      epoch: "current",
      locations: [{ seq: 1, role: "assistant", count: 2 }],
      nextCursor: null,
      error: null,
    },
  });
});

test("two active directory subscribers with different visibility release independently and consume only their own changes", async () => {
  const visible = storedAgent("alpha", "design", "Public", { updatedAt: now });
  const hidden = storedAgent("beta", "build", "Worker", { background: true });
  const { session, rpc, connect, subscribers, frames, records } = openRoster([visible, hidden]);
  const source = connect("foreground");
  const all = { name: "all" };
  session.updateClientCapabilities(
    { [CLIENT_CAPS.ownedSubscriptions]: true, [CLIENT_CAPS.backgroundAgents]: true },
    all,
  );
  const read = {
    type: "fetch_agents_request",
    scope: "active",
    sync: {},
    subscribe: {},
    requestId: "watch",
  } satisfies SessionInboundMessage;
  expect(await rpc(source, { ...read, filter: { workspaceId: "design" } })).toEqual({
    type: "rpc_error",
    payload: {
      requestId: "watch",
      requestType: read.type,
      error: "Sequenced agent directory reads require scope=active and no filter.",
      code: "invalid_request",
    },
  });
  expect(subscribers.size).toBe(0);
  expect(session.delivery.registrationCount).toBe(0);
  const first = await rpc(source, read);
  const a = subscriptionFor(session, source, "agents");
  expect(first).toMatchObject({
    type: "fetch_agents_response",
    payload: {
      requestId: "watch",
      subscriptionId: a,
      entries: [{ agent: { id: "alpha" }, syncSeq: 1 }],
      sync: { generation, mode: "snapshot", headSeq: 2, reason: "no_cursor", removals: [] },
    },
  });
  const full = await rpc(all, { ...read, includeBackground: true });
  const b = subscriptionFor(session, all, "agents");
  expect(full).toMatchObject({
    type: "fetch_agents_response",
    payload: {
      requestId: "watch",
      subscriptionId: b,
      entries: [
        { agent: { id: "alpha" }, syncSeq: 1 },
        { agent: { id: "beta" }, syncSeq: 2 },
      ],
      sync: {
        generation: `${generation}:background`,
        mode: "snapshot",
        headSeq: 2,
        reason: "no_cursor",
        removals: [],
      },
    },
  });
  expect(subscribers.size).toBe(1);
  const remove = async (agentId: string) => {
    const row = records.get(agentId);
    records.delete(agentId);
    for (const listener of subscribers)
      listener({ type: "agent_removed", agentId, workspaceId: row?.workspaceId, internal: false });
    await setImmediate();
  };
  await remove("beta");
  expect(frames.splice(0)).toEqual([
    {
      source: all,
      message: {
        type: "agent_update",
        payload: {
          kind: "remove",
          agentId: "beta",
          subscriptionId: b,
          generation: `${generation}:background`,
          seq: 3,
        },
      },
    },
  ]);
  session.clearAgentTimelineSubscription(all);
  await setImmediate();
  expect(subscribers.size).toBe(1);
  await remove("alpha");
  expect(frames.splice(0)).toEqual([
    {
      source,
      message: {
        type: "agent_update",
        payload: { kind: "remove", agentId: "alpha", subscriptionId: a, generation, seq: 4 },
      },
    },
  ]);
  expect(
    await rpc(source, {
      type: "subscription.release.request",
      requestId: "release",
      subscriptionId: a,
    }),
  ).toEqual({
    type: "subscription.release.response",
    payload: { requestId: "release", subscriptionId: a },
  });
  expect(subscribers.size).toBe(0);
  expect(session.delivery.registrationCount).toBe(0);
});

test("a queued agent report survives one waiter's disconnect and another's timeout until explicit release of the queue", async () => {
  const agentId = "lead";
  const { session, connect, rpc, delivery, frames, dispatches } = openRoster([
    storedAgent(agentId, "design", "Project lead"),
    storedAgent("sender", "docs", "Reviewer"),
  ]);
  const author = connect("author");
  const send = {
    type: "send_agent_message_request",
    agentId: "Project lead",
    text: "Report ready",
    requestId: "submit",
    sourceAgentId: "sender",
    activeTurnBehavior: "steer",
  } satisfies SessionInboundMessage;
  expect(await rpc(author, { ...send, agentId: "unknown" })).toEqual({
    type: "send_agent_message_response",
    payload: {
      requestId: "submit",
      agentId: "unknown",
      accepted: false,
      error: "Agent not found: unknown",
    },
  });
  const sent = await rpc(author, send);
  if (sent.type !== "send_agent_message_response" || !sent.payload.messageId)
    throw new Error("Missing queued report receipt");
  const { messageId } = sent.payload;
  expect(sent.payload).toEqual({
    requestId: "submit",
    agentId,
    accepted: true,
    deliveryStatus: "queued",
    activeTurnBehavior: "queue",
    messageId,
    guidance: expect.stringContaining(
      "The agent is working and reads your message when its current turn ends.",
    ),
    error: null,
  });
  expect(await delivery.list(agentId)).toMatchObject({
    held: false,
    items: [
      {
        id: messageId,
        text: "Report ready",
        state: "queued",
        source: { kind: "agent-message", agentId: "sender", title: "Reviewer" },
      },
    ],
  });
  const lost = connect("lost");
  const impatient = connect("short wait");
  const patient = connect("long wait");
  const wait = {
    type: "wait_for_finish_request",
    requestId: "finish",
    agentId,
    timeoutMs: 500,
  } satisfies SessionInboundMessage;
  const disconnected = session.handleMessage(wait, lost);
  const limited = session.handleMessage(wait, impatient);
  const pending = session.handleMessage({ ...wait, timeoutMs: 5000 }, patient);
  await setImmediate();
  expect(session.getRuntimeMetrics().inflightRequests).toBe(3);
  session.clearAgentTimelineSubscription(lost);
  await disconnected;
  await vi.advanceTimersByTimeAsync(499);
  expect(frames).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  await limited;
  expect(frames.splice(0)).toEqual([
    {
      source: impatient,
      message: {
        type: "wait_for_finish_response",
        payload: {
          requestId: "finish",
          status: "timeout",
          final: expect.objectContaining({ id: agentId, status: "closed" }),
          lastMessage: null,
          error: null,
        },
      },
    },
  ]);
  expect(session.getRuntimeMetrics().inflightRequests).toBe(1);
  expect(dispatches).toEqual([]);
  await session.handleMessage(
    {
      type: "agent.queue.promote.request",
      agentId,
      messageId,
      activeTurnBehavior: "interrupt",
      requestId: "now",
    },
    author,
  );
  await pending;
  expect(dispatches).toEqual([[messageId]]);
  expect(await delivery.list(agentId)).toEqual({ held: false, items: [] });
  expect(frames.filter((frame) => frame.source === author)).toEqual([
    {
      source: author,
      message: {
        type: "agent.queue.promote.response",
        payload: {
          requestId: "now",
          agentId,
          messageId,
          promoted: true,
          dispatchedIds: [messageId],
          reason: null,
          error: null,
        },
      },
    },
  ]);
  expect(frames.filter((frame) => frame.source === patient)).toEqual([
    {
      source: patient,
      message: {
        type: "wait_for_finish_response",
        payload: {
          requestId: "finish",
          status: "idle",
          final: expect.objectContaining({ id: agentId, title: "Project lead" }),
          lastMessage: "Last reply: lead",
          error: null,
        },
      },
    },
  ]);
  expect(frames).toHaveLength(2);
  expect(session.getRuntimeMetrics().inflightRequests).toBe(0);
  await vi.advanceTimersByTimeAsync(5000);
  expect(frames).toHaveLength(2);
});

test("finish lookup rejects ambiguous titles and prefixes before waiting, then distinguishes permission, failed and settled records", async () => {
  const one = storedAgent("agent-01", "design", "Shared", {
    attentionReason: "permission",
    requiresAttention: true,
  });
  const two = storedAgent("agent-02", "docs", "Shared", {
    lastStatus: "error",
    lastError: "Build failed",
  });
  const waits: string[] = [];
  let failed = true;
  const { connect, rpc } = openRoster([one, two], {
    manager: {
      async waitForProviderSwitchUnlessAborted(id) {
        waits.push(id);
        if (failed) throw new Error("Switch interrupted");
      },
    },
  });
  const source = connect("activity");
  const finish = (agentId: string) =>
    rpc(source, { type: "wait_for_finish_request", agentId, requestId: "finish" });
  const failure = (error: string) => ({
    type: "wait_for_finish_response",
    payload: { requestId: "finish", status: "error", final: null, error, lastMessage: null },
  });
  expect(await finish("Shared")).toEqual(
    failure('Agent title "Shared" is ambiguous (agent-01, agent-02)'),
  );
  expect(await finish("agent-")).toEqual(
    failure('Agent identifier "agent-" is ambiguous (agent-01, agent-02)'),
  );
  expect(waits).toEqual([]);
  expect(await finish(one.id)).toMatchObject({
    type: "wait_for_finish_response",
    payload: {
      requestId: "finish",
      status: "error",
      final: { id: one.id },
      error: "Switch interrupted",
      lastMessage: null,
    },
  });
  failed = false;
  expect(await finish(one.id)).toMatchObject({
    type: "wait_for_finish_response",
    payload: {
      requestId: "finish",
      status: "permission",
      final: { id: one.id, attentionReason: "permission" },
      error: null,
      lastMessage: "Last reply: agent-01",
    },
  });
  expect(await finish(two.id)).toMatchObject({
    type: "wait_for_finish_response",
    payload: {
      requestId: "finish",
      status: "error",
      final: { id: two.id, lastError: "Build failed" },
      error: "Build failed",
      lastMessage: "Last reply: agent-02",
    },
  });
  expect(waits).toEqual([one.id, one.id, two.id]);
});

test("detaching a dormant grandchild republishes its root membership, and metadata edits survive retry and rediscovery", async () => {
  const root = storedAgent("root", "docs", "Lead");
  const parent = storedAgent("parent", "docs", "Reviewer", {
    labels: { "paseo.parent-agent-id": "root" },
  });
  const child = storedAgent("child", "design", "Draft", {
    labels: { "paseo.parent-agent-id": "parent", lane: "red" },
  });
  const names: Parameters<AgentManager["updateAgentMetadata"]>[] = [];
  let locked = true;
  const { connect, rpc, session, frames } = openRoster([root, parent, child], {
    manager: {
      async detachAgent(id) {
        if (id !== child.id) throw new Error(`Agent not found: ${id}`);
        child.labels = { lane: "red" };
        return { live: false, previousParentAgentId: parent.id, record: child };
      },
      async updateAgentMetadata(...args) {
        names.push(args);
        if (locked) throw new Error("Draft is locked");
        const [, updates] = args;
        child.title = updates.title;
      },
    },
  });
  const author = connect("editor");
  const observer = connect("roots");
  const read = {
    type: "fetch_agents_request",
    requestId: "roots",
    filter: { excludeSubagents: true, projectKeys: ["studio"] },
    sort: [{ key: "title", direction: "asc" }],
  } satisfies SessionInboundMessage;
  const initial = await rpc(observer, { ...read, subscribe: {} });
  const subscriptionId = subscriptionFor(session, observer, "agents");
  expect(initial).toMatchObject({
    type: "fetch_agents_response",
    payload: { requestId: "roots", subscriptionId, entries: [], pageInfo: { totalCount: 0 } },
  });
  expect(
    await rpc(author, { type: "agent.detach.request", requestId: "missing", agentId: "missing" }),
  ).toEqual({
    type: "agent.detach.response",
    payload: {
      requestId: "missing",
      agentId: "missing",
      accepted: false,
      error: "Agent not found: missing",
    },
  });
  await session.handleMessage(
    { type: "agent.detach.request", requestId: "detach", agentId: child.id },
    author,
  );
  expect(frames.splice(0)).toMatchObject([
    {
      source: observer,
      message: {
        type: "agent_update",
        payload: {
          subscriptionId,
          kind: "upsert",
          agent: { id: child.id, labels: { lane: "red" } },
          project: { projectKey: "studio" },
        },
      },
    },
    {
      source: author,
      message: {
        type: "agent.detach.response",
        payload: { requestId: "detach", agentId: child.id, accepted: true, error: null },
      },
    },
  ]);
  expect(
    await rpc(observer, {
      type: "subscription.release.request",
      requestId: "done",
      subscriptionId,
    }),
  ).toEqual({
    type: "subscription.release.response",
    payload: { requestId: "done", subscriptionId },
  });
  const change = {
    type: "update_agent_request",
    requestId: "edit",
    agentId: child.id,
    name: "  Review ready  ",
  } satisfies SessionInboundMessage;
  expect(await rpc(author, { ...change, name: "  " })).toEqual({
    type: "update_agent_response",
    payload: {
      requestId: "edit",
      agentId: child.id,
      accepted: false,
      error: "Nothing to update (provide name, labels and/or createdBy)",
    },
  });
  expect(await rpc(author, change)).toEqual({
    type: "update_agent_response",
    payload: { requestId: "edit", agentId: child.id, accepted: false, error: "Draft is locked" },
  });
  locked = false;
  expect(await rpc(author, { ...change, requestId: "retry" })).toEqual({
    type: "update_agent_response",
    payload: { requestId: "retry", agentId: child.id, accepted: true, error: null },
  });
  expect(names).toEqual([
    [child.id, { title: "Review ready" }],
    [child.id, { title: "Review ready" }],
  ]);
  expect(
    await rpc(observer, { ...read, filter: { ...read.filter, query: "ready" } }),
  ).toMatchObject({
    type: "fetch_agents_response",
    payload: {
      requestId: "roots",
      entries: [
        {
          agent: { id: child.id, title: "Review ready", labels: { lane: "red" } },
          project: { projectKey: "studio" },
        },
      ],
      pageInfo: { totalCount: 1, hasMore: false },
    },
  });
});

test("stored provider children project history by client, skip running children on archive, and notify legacy and current observers differently", async () => {
  const timeline = new AgentTimeline();
  onTestFinished(() => timeline.close());
  const children = new ProviderSubagentStore(timeline);
  const parentAgentId = "parent";
  const subagentId = "review";
  const item = { type: "assistant_message", text: "Reviewed" } as const;
  await timeline.create({ agentId: parentAgentId });
  await children.apply(parentAgentId, "codex", {
    type: "upsert",
    id: subagentId,
    title: "Review",
    status: "completed",
    timestamp: "2026-12-10T00:00:00.000Z",
  });
  await children.apply(parentAgentId, "codex", {
    type: "upsert",
    id: "running",
    title: "Tests",
    status: "running",
    timestamp: "2026-12-11T00:00:00.000Z",
  });
  const row = await children.apply(parentAgentId, "codex", {
    type: "timeline",
    id: subagentId,
    item,
    timestamp: now,
  });
  if (row?.type !== "timeline") throw new Error("Missing child history");
  const { epoch } = row;
  const { rpc, connect, session, frames, subscribers } = openRoster(
    [storedAgent(parentAgentId, "design", "Parent")],
    {
      manager: {
        reconcilePendingProviderSwitch: async () => {},
        hasStoredHistory: async () => true,
        listProviderSubagents: (id, options) => children.list(id, options),
        getProviderSubagent: (id, childId) => children.get(id, childId),
        fetchProviderSubagentTimeline: (id, childId, options) =>
          children.fetchTimeline(id, childId, options),
        async archiveProviderSubagents(id, options) {
          const result = await children.archiveFinished(id, options);
          for (const event of result.events)
            for (const listener of subscribers) listener({ type: "provider_subagent", event });
          return { archived: result.archived, skippedIds: result.skippedIds };
        },
      },
    },
  );
  const basic = connect("basic");
  const modern = { name: "modern" };
  session.updateClientCapabilities(
    {
      [CLIENT_CAPS.ownedSubscriptions]: true,
      [CLIENT_CAPS.projectedSubagentTimeline]: true,
      [CLIENT_CAPS.providerSubagentArchive]: true,
    },
    modern,
  );
  const read = {
    type: "agent.provider_subagents.timeline.get.request",
    requestId: "history",
    parentAgentId,
    subagentId,
  } satisfies SessionInboundMessage;
  expect(await rpc(basic, { ...read, subagentId: "absent" })).toMatchObject({
    type: "agent.provider_subagents.timeline.get.response",
    payload: {
      requestId: "history",
      parentAgentId,
      subagentId: "absent",
      rows: [],
      descriptor: null,
      error: "Provider subagent not found",
    },
  });
  expect(await rpc(basic, read)).toMatchObject({
    type: "agent.provider_subagents.timeline.get.response",
    payload: {
      requestId: "history",
      parentAgentId,
      subagentId,
      epoch,
      rows: [
        {
          seq: 1,
          item: {
            type: "assistant_message",
            text: "Please upgrade the Paseo app to view this subagent conversation.",
          },
        },
      ],
      error: null,
    },
  });
  expect(await rpc(modern, read)).toMatchObject({
    type: "agent.provider_subagents.timeline.get.response",
    payload: {
      requestId: "history",
      parentAgentId,
      subagentId,
      epoch,
      rows: [{ seq: 1, seqStart: 1, seqEnd: 1, timestamp: now, item }],
      endCursor: { seq: 1, epoch },
      error: null,
    },
  });
  const observeChildren = {
    type: "session.events.set_subscription.request",
    requestId: "children",
    events: ["agent.provider_subagents.update"],
  } satisfies SessionInboundMessage;
  for (const source of [basic, modern]) {
    const reply = await rpc(source, observeChildren);
    expect(reply).toEqual({
      type: "session.events.set_subscription.response",
      payload: {
        requestId: "children",
        subscriptionId: subscriptionFor(session, source, "events"),
      },
    });
  }
  const basicId = subscriptionFor(session, basic, "events");
  const modernId = subscriptionFor(session, modern, "events");
  const archive = {
    type: "agent.provider_subagents.archive.request",
    requestId: "archive",
    parentAgentId,
    subagentIds: [subagentId, "running"],
  } satisfies SessionInboundMessage;
  await session.handleMessage(archive, modern);
  await setImmediate();
  const expectedArchive = {
    type: "agent.provider_subagents.archive.response",
    payload: {
      requestId: "archive",
      parentAgentId,
      archived: [{ subagentId, archivedAt: now }],
      skippedIds: ["running"],
      error: null,
    },
  };
  const delivered = frames.splice(0);
  expect(delivered).toHaveLength(3);
  expect(delivered).toEqual(
    expect.arrayContaining([
      { source: modern, message: expectedArchive },
      {
        source: basic,
        message: {
          type: "agent.provider_subagents.update",
          payload: { subscriptionId: basicId, kind: "remove", parentAgentId, subagentId },
        },
      },
      {
        source: modern,
        message: {
          type: "agent.provider_subagents.update",
          payload: {
            subscriptionId: modernId,
            kind: "upsert",
            subagent: expect.objectContaining({
              id: subagentId,
              parentAgentId,
              title: "Review",
              status: "completed",
              archivedAt: now,
            }),
          },
        },
      },
    ]),
  );
  expect(await rpc(modern, archive)).toEqual(expectedArchive);
  const list = {
    type: "agent.provider_subagents.list.request",
    requestId: "list",
    parentAgentId,
  } satisfies SessionInboundMessage;
  expect(await rpc(basic, list)).toMatchObject({
    type: "agent.provider_subagents.list.response",
    payload: { requestId: "list", subagents: [{ id: "running", status: "running" }], error: null },
  });
  expect(await rpc(modern, { ...list, includeArchived: true })).toMatchObject({
    type: "agent.provider_subagents.list.response",
    payload: {
      requestId: "list",
      subagents: [
        { id: subagentId, archivedAt: now },
        { id: "running", archivedAt: null },
      ],
      error: null,
    },
  });
  session.clearAgentTimelineSubscription(basic);
  session.clearAgentTimelineSubscription(modern);
  await setImmediate();
  expect(subscribers.size).toBe(0);
  expect(session.delivery.registrationCount).toBe(0);
});
