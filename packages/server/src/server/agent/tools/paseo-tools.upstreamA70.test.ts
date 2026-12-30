import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { WorkspaceDescriptorPayloadSchema } from "@getpaseo/protocol/messages";
import { buildStoredAgentPayload } from "../agent-projections.js";
import type { ToolHosts } from "../host-operations/index.js";
import { createObservationBuffer } from "../agent-subscriptions/internal/observation-buffer.js";
import { expect, onTestFinished, test, vi } from "vitest";
import { ScheduleSummarySchema, type StoredSchedule } from "@getpaseo/protocol/schedule/types";
import { ScheduleService, type ScheduleServiceOptions } from "../../schedule/service.js";

import { createTestLogger } from "../../../test-utils/test-logger.js";
import { createTestProjectConfigStore } from "../../../test-utils/project-config-store.js";
import { AgentManager, type ManagedAgent } from "../agent-manager.js";
import { AgentStorage, type StoredAgentRecord } from "../agent-storage.js";
import { ProviderSnapshotManager } from "../provider-snapshot-manager.js";
import { createTempDirSync, removeTempDirSync } from "../../../test-utils/temp-dir.js";
import { createPaseoToolCatalog, type PaseoToolHostDependencies } from "./paseo-tools.js";
import {
  createPersistedWorkspaceRecord,
  type PersistedWorkspaceRecord,
} from "../../workspace-registry.js";
import type { WorkspaceArchive } from "../../workspace-archive/index.js";
import {
  createAgentMessageDelivery,
  createMemoryAgentMessageQueueStore,
} from "../agent-messages/index.js";
import {
  createAgentSubscriptions,
  createMemoryAgentSubscriptionStore,
} from "../agent-subscriptions/index.js";
import { z } from "zod";

test("Paseo tools expose empty permission state and honor the public disabled-tool policy", async () => {
  const root = createTempDirSync("paseo-tools-upstream-a70-");
  const logger = createTestLogger();
  const agentManager = new AgentManager({ logger });
  const agentStorage = new AgentStorage(`${root}/agents`, logger);
  const providerSnapshotManager = new ProviderSnapshotManager({ logger });

  try {
    const catalog = createPaseoToolCatalog({
      projectConfigStore: createTestProjectConfigStore(),
      agentManager,
      agentStorage,
      providerSnapshotManager,
      logger,
    });
    await expect(catalog.executeTool("list_pending_permissions", {})).resolves.toEqual({
      content: [],
      structuredContent: { permissions: [] },
    });

    const disabled = createPaseoToolCatalog({
      projectConfigStore: createTestProjectConfigStore(),
      agentManager,
      agentStorage,
      providerSnapshotManager,
      paseoToolPolicy: { enabled: true, disabledTools: ["list_pending_permissions"] },
      logger,
    });
    expect(disabled.tools.has("list_pending_permissions")).toBe(false);
    await expect(disabled.executeTool("list_pending_permissions", {})).rejects.toThrow(
      "Paseo tool not found: list_pending_permissions",
    );
  } finally {
    await providerSnapshotManager.shutdown();
    removeTempDirSync(root);
  }
});

const now = "2026-12-28T00:00:00.000Z";
const success = { content: [], structuredContent: { success: true } };

function scheduleCatalog(runner?: ScheduleServiceOptions["runner"]) {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: new Date(now) });
  const root = createTempDirSync("offline-tool-schedules-", { cleanup: "manual" });
  const logger = createTestLogger();
  const agentManager = new AgentManager({ logger });
  const agentStorage = new AgentStorage(`${root}/agents`, logger);
  const providerSnapshotManager = new ProviderSnapshotManager({ logger });
  const unexpected = async () => {
    throw new Error("Unexpected provider or workspace launch");
  };
  const scheduleService = new ScheduleService({
    paseoHome: root,
    logger,
    agentManager,
    agentStorage,
    createAgent: unexpected,
    createDirectoryWorkspace: unexpected,
    createPaseoWorktreeWorkspace: unexpected,
    archiveWorkspace: unexpected,
    runner: runner ?? unexpected,
  });
  onTestFinished(async () => {
    try {
      await scheduleService.stop();
      await providerSnapshotManager.shutdown();
    } finally {
      vi.useRealTimers();
      removeTempDirSync(root);
    }
  });
  const catalog = createPaseoToolCatalog({
    logger,
    agentManager,
    agentStorage,
    providerSnapshotManager,
    projectConfigStore: createTestProjectConfigStore(),
    scheduleService,
  });
  const input = {
    name: "  nightly  ",
    prompt: "   Check reports  ",
    cron: "  0 2 * * *  ",
    timezone: " UTC ",
    cwd: root,
    provider: "codex/reporting",
    archiveOnFinish: false,
    isolation: "local",
    maxRuns: 3,
    expiresIn: "48h",
  };
  return { catalog, scheduleService, input, root };
}

test("concurrent named schedule submissions share one identity; a paused edit survives resume without its old expiry", async () => {
  const { catalog, input, root } = scheduleCatalog();
  const [first, repeat] = await Promise.all([
    catalog.executeTool("create_schedule", input),
    catalog.executeTool("create_schedule", { ...input, name: "nightly" }),
  ]);
  const { id } = ScheduleSummarySchema.parse(first.structuredContent);
  const created = {
    id,
    name: "nightly",
    prompt: "Check reports",
    cadence: { type: "cron", expression: "0 2 * * *", timezone: "UTC" },
    target: {
      type: "new-agent",
      config: {
        cwd: root,
        provider: "codex",
        model: "reporting",
        archiveOnFinish: false,
        isolation: "local",
      },
    },
    status: "active",
    createdAt: now,
    updatedAt: now,
    nextRunAt: "2026-12-28T02:00:00.000Z",
    lastRunAt: null,
    pausedAt: null,
    expiresAt: "2026-12-30T00:00:00.000Z",
    maxRuns: 3,
  };
  expect(first).toEqual({ content: [], structuredContent: created });
  expect(repeat).toEqual(first);
  await expect(catalog.executeTool("list_schedules", {})).resolves.toEqual({
    content: [],
    structuredContent: { schedules: [created] },
  });
  await expect(catalog.executeTool("pause_schedule", { id })).resolves.toEqual(success);
  const edited = {
    ...created,
    status: "paused",
    pausedAt: now,
    nextRunAt: null,
    expiresAt: null,
    maxRuns: null,
    name: null,
    prompt: "Review reports",
    cadence: { type: "cron", expression: "*/15 * * * *", timezone: "UTC" },
    target: {
      type: "new-agent",
      config: {
        cwd: root,
        provider: "pi",
        model: "review",
        modeId: "plan",
        archiveOnFinish: true,
        isolation: "local",
      },
    },
    runs: [],
  };
  await expect(
    catalog.executeTool("update_schedule", {
      id,
      name: null,
      prompt: " Review reports ",
      provider: "pi/review",
      model: "review",
      mode: "plan",
      archiveOnFinish: true,
      every: "15m",
      clearExpires: true,
      maxRuns: null,
    }),
  ).resolves.toEqual({ content: [], structuredContent: edited });
  await expect(catalog.executeTool("resume_schedule", { id })).resolves.toEqual(success);
  await expect(catalog.executeTool("inspect_schedule", { id })).resolves.toEqual({
    content: [],
    structuredContent: {
      ...edited,
      status: "active",
      pausedAt: null,
      nextRunAt: "2026-12-28T00:15:00.000Z",
    },
  });
  await expect(catalog.executeTool("delete_schedule", { id })).resolves.toEqual(success);
  await expect(catalog.executeTool("inspect_schedule", { id })).rejects.toMatchObject({
    name: "PaseoToolInputError",
    status: 400,
    message: `Schedule not found: ${id}`,
  });
  await expect(catalog.executeTool("list_schedules", {})).resolves.toEqual({
    content: [],
    structuredContent: { schedules: [] },
  });
});

test("schedule argument errors identify invalid fields and leave the stored schedule unchanged", async () => {
  const { catalog, input } = scheduleCatalog();
  const created = ScheduleSummarySchema.parse(
    (await catalog.executeTool("create_schedule", input)).structuredContent,
  );
  const { id } = created;
  await expect(
    catalog.executeTool("update_schedule", { id, cron: "0 1 * * *", timezone: "No/SuchZone" }),
  ).rejects.toMatchObject({
    name: "PaseoToolInputError",
    status: 400,
    issues: [
      { code: "custom", path: ["timezone"], message: "Invalid cron time zone: No/SuchZone" },
    ],
  });
  const invalid: Array<[Record<string, unknown>, string]> = [
    [{ every: "7m" }, "7m cannot be represented faithfully by five-field cron"],
    [{ every: "1h", cron: "0 8 * * *" }, "Specify at most one of every or cron"],
    [{ expiresIn: "1h", clearExpires: true }, "Specify at most one of expiresIn or clearExpires"],
    [{ provider: "pi/" }, "provider must be <provider> or <provider>/<model>"],
    [{ provider: "pi/new", model: null }, "provider specifies a model but model is null"],
    [{ provider: "pi/new", model: "old" }, "Conflicting model values provided"],
  ];
  for (const [patch, message] of invalid) {
    await expect(
      catalog.executeTool("update_schedule", { id, prompt: "Must not persist", ...patch }),
    ).rejects.toMatchObject({ name: "PaseoToolInputError", status: 400, message });
  }
  await expect(catalog.executeTool("delete_schedule", { id: "invalid/id" })).rejects.toMatchObject({
    name: "PaseoToolInputError",
    status: 400,
    message: 'Invalid schedule id: "invalid/id"',
  });
  await expect(catalog.executeTool("inspect_schedule", { id })).resolves.toEqual({
    content: [],
    structuredContent: { ...created, runs: [] },
  });
});

function latch() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

test("manual schedule runs reject overlap, expose failure history, and retry without shifting the next cron slot", async () => {
  const started = latch();
  const release = latch();
  const runIds: string[] = [];
  const { catalog, scheduleService, input } = scheduleCatalog(async (_schedule, runId) => {
    runIds.push(runId);
    if (runIds.length === 1) {
      started.open();
      await release.promise;
      throw new Error("report unavailable");
    }
    return { agentId: null, output: "report ready" };
  });
  await scheduleService.start();
  const created = ScheduleSummarySchema.parse(
    (await catalog.executeTool("create_schedule", input)).structuredContent,
  );
  const { id } = created;
  const first = catalog.executeTool("run_schedule_once", { id });
  await Promise.race([started.promise, first]);
  const running = {
    id: runIds[0],
    scheduledFor: now,
    startedAt: now,
    endedAt: null,
    status: "running",
    agentId: null,
    output: null,
    error: null,
  };
  try {
    await expect(catalog.executeTool("schedule_logs", { id })).resolves.toEqual({
      content: [],
      structuredContent: { runs: [running] },
    });
    await expect(catalog.executeTool("run_schedule_once", { id })).rejects.toMatchObject({
      name: "PaseoToolInputError",
      status: 400,
      message: `Schedule ${id} is already running`,
    });
  } finally {
    release.open();
    await first;
  }
  const failed = { ...running, endedAt: now, status: "failed", error: "report unavailable" };
  await expect(first).resolves.toEqual({
    content: [],
    structuredContent: { ...created, lastRunAt: now, runs: [failed] },
  });
  const later = "2026-12-28T00:05:00.000Z";
  vi.setSystemTime(new Date(later));
  const retried = await catalog.executeTool("run_schedule_once", { id });
  expect(runIds).toHaveLength(2);
  expect(new Set(runIds).size).toBe(2);
  const succeeded = {
    ...running,
    id: runIds[1],
    status: "succeeded",
    scheduledFor: later,
    startedAt: later,
    endedAt: later,
    output: "report ready",
  };
  expect(retried).toEqual({
    content: [],
    structuredContent: {
      ...created,
      lastRunAt: later,
      updatedAt: later,
      runs: [failed, succeeded],
    },
  });
  await expect(catalog.executeTool("schedule_logs", { id })).resolves.toEqual({
    content: [],
    structuredContent: { runs: [failed, succeeded] },
  });
});

const callerId = "aaaaaaaa-0000-4000-8000-000000000001";
const workerId = "bbbbbbbb-0000-4000-8000-000000000002";
const peerId = "bbbbcccc-0000-4000-8000-000000000003";
const workspaceId = "wks_notes";
const projectPath = "/synthetic/notes";
const localId = "srv-local";
const actor = { clientId: "memory-client", clientName: "Editor" };

function managed(id: string, title: string): ManagedAgent {
  return {
    id,
    provider: "codex",
    cwd: projectPath,
    workspaceId,
    createdBy: actor,
    lifecycle: "closed",
    session: null,
    activeForegroundTurnId: null,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: true,
    },
    config: {
      provider: "codex",
      cwd: projectPath,
      title,
      model: "local-review",
      thinkingOptionId: "high",
      systemPrompt: "Review notes",
      providerOptions: { plan_mode: true },
    },
    createdAt: new Date(now),
    updatedAt: new Date(now),
    availableModes: [],
    currentModeId: "auto",
    pendingPermissions: new Map(),
    bufferedPermissionResolutions: new Map(),
    inFlightPermissionResponses: new Set(),
    policyAnsweredPermissions: new Set(),
    pendingTurnClaim: null,
    persistence: null,
    lastUserMessageAt: null,
    activeTurnId: null,
    activeTurnStartedAt: null,
    attention: { requiresAttention: false },
    foregroundTurnWaiters: new Set(),
    finalizedForegroundTurnIds: new Set(),
    unsubscribeSession: null,
    labels: {},
    metadata: {},
  };
}
function memoryHost() {
  const logger = createTestLogger();
  const agentManager = new AgentManager({ logger });
  const agentStorage = new AgentStorage("/synthetic/not-opened", logger);
  const providerSnapshotManager = new ProviderSnapshotManager({ logger });
  const caller = managed(callerId, "Reviewer");
  const worker = managed(workerId, "Worker");
  worker.labels = { "paseo.parent-agent-id": callerId };
  worker.lastSettledTurnId = "previous-turn";
  const agents = [caller, worker, managed(peerId, "Peer")];
  const records = new Map<string, StoredAgentRecord>();
  vi.spyOn(agentManager, "getAgent").mockImplementation(
    (id) => agents.find((a) => a.id === id) ?? null,
  );
  vi.spyOn(agentManager, "listAgents").mockImplementation(() => agents);
  vi.spyOn(agentManager, "canSteer").mockReturnValue(false);
  vi.spyOn(agentStorage, "get").mockImplementation(async (id) => records.get(id) ?? null);
  vi.spyOn(agentStorage, "listActive").mockImplementation(async () => [...records.values()]);
  onTestFinished(async () => {
    await providerSnapshotManager.shutdown();
  });
  const deps: PaseoToolHostDependencies = {
    logger,
    agentManager,
    agentStorage,
    providerSnapshotManager,
    projectConfigStore: createTestProjectConfigStore(),
    serverId: localId,
    callerAgentId: callerId,
  };
  function catalog(overrides: Partial<PaseoToolHostDependencies> = {}) {
    return createPaseoToolCatalog({ ...deps, ...overrides });
  }
  return { deps, catalog, caller, worker, agents, records, agentManager, providerSnapshotManager };
}
function hostFailure(message: string, serverId = localId) {
  const failure = { serverId, error: message };
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(failure) }],
    structuredContent: failure,
  };
}
function workspaces() {
  const host = memoryHost();
  const records = new Map<string, PersistedWorkspaceRecord>();
  const changes: string[][] = [];
  const registry: NonNullable<PaseoToolHostDependencies["workspaceRegistry"]> = {
    get: async (id) => records.get(id) ?? null,
    listActive: async () => [...records.values()].filter((row) => !row.archivedAt),
    upsert: async (record) => {
      records.set(record.workspaceId, record);
    },
    update: async (id, mutate) => {
      const record = records.get(id);
      if (!record) return null;
      const updated = mutate(record);
      records.set(id, updated);
      return updated;
    },
  };
  const provision = vi.fn<
    NonNullable<PaseoToolHostDependencies["createManagedDirectoryWorkspace"]>
  >(async (input) =>
    createPersistedWorkspaceRecord({
      workspaceId,
      projectId: null,
      cwd: projectPath,
      kind: "directory",
      displayName: "notes",
      title: input.title,
      background: input.background,
      metadata: input.metadata,
      isPaseoOwnedDirectory: true,
      createdAt: now,
      updatedAt: now,
    }),
  );
  const options: PaseoToolHostDependencies = {
    ...host.deps,
    workspaceRegistry: registry,
    listActiveWorkspaces: registry.listActive,
    createManagedDirectoryWorkspace: provision,
    emitWorkspaceUpdatesForWorkspaceIds: async (ids) => {
      changes.push([...ids]);
    },
  };
  return { ...host, options, provision, records, changes, tools: createPaseoToolCatalog(options) };
}

test("managed workspace creation persists inherited ownership; edits replace top-level metadata and clearing the title restores its derived name", async () => {
  const { caller, tools, records, changes, provision } = workspaces();
  caller.background = true;
  const createdBy = { ...actor, virtual: true };
  const metadata = { issues: ["#42"], notes: { draft: true }, remove: "old" };
  const summary = {
    workspaceId,
    projectId: null,
    cwd: projectPath,
    kind: "directory",
    isolation: "managed",
    title: "Notes",
    background: true,
    createdBy,
    parentWorkspaceId: null,
    metadata,
    serverId: localId,
  };
  await expect(
    tools.executeTool("create_workspace", {
      isolation: "managed",
      title: "  Notes ",
      metadata: { ...metadata, ignored: null },
    }),
  ).resolves.toEqual({ content: [], structuredContent: summary });
  expect(provision.mock.calls).toEqual([
    [{ title: "Notes", background: true, createdBy, callerWorkspaceId: workspaceId, metadata }],
  ]);
  expect(records.get(workspaceId)).toMatchObject({
    title: "Notes",
    createdBy,
    background: true,
    metadata,
  });
  await expect(tools.executeTool("rename_workspace", { title: "  Review  " })).resolves.toEqual({
    content: [],
    structuredContent: { workspaceId, title: "Review", success: true },
  });
  expect(records.get(workspaceId)?.title).toBe("Review");
  const updatedMetadata = { issues: ["#42"], notes: { ready: true } };
  await expect(
    tools.executeTool("update_workspace", {
      title: null,
      metadata: { notes: { ready: true }, remove: null },
    }),
  ).resolves.toEqual({
    content: [],
    structuredContent: { ...summary, title: null, metadata: updatedMetadata },
  });
  expect(records.get(workspaceId)).toMatchObject({
    title: null,
    displayName: "notes",
    createdBy,
    metadata: updatedMetadata,
  });
  expect(records.get(workspaceId)?.metadata).toEqual(updatedMetadata);
  expect(changes).toEqual([[workspaceId], [workspaceId]]);
});

test("invalid placement or metadata never provisions or writes a workspace; archived workspaces refuse both edit paths", async () => {
  const { tools, caller, provision, changes, records } = workspaces();
  await expect(
    tools.executeTool("create_workspace", { isolation: "managed", path: "/outside" }),
  ).resolves.toEqual(hostFailure("path cannot be set when isolation is managed"));
  await expect(
    tools.executeTool("create_workspace", { isolation: "managed", branchName: "feature" }),
  ).resolves.toEqual(hostFailure("Worktree options require isolation worktree"));
  await expect(
    tools.executeTool("create_workspace", {
      isolation: "managed",
      metadata: { cost: { limit: Infinity } },
    }),
  ).resolves.toEqual(hostFailure("Invalid metadata value: numbers must be finite"));
  caller.createdBy = undefined;
  await expect(
    tools.executeTool("create_workspace", { isolation: "managed", title: "No role" }),
  ).resolves.toEqual(hostFailure("请联系管理员分配角色"));
  expect(provision.mock.calls).toEqual([]);
  caller.createdBy = actor;
  await tools.executeTool("create_workspace", { isolation: "managed", title: "Protected" });
  const active = records.get(workspaceId);
  if (!active) throw new Error("Workspace was not stored");
  await expect(
    tools.executeTool("update_workspace", { title: "should not persist", metadata: { bad: [1n] } }),
  ).resolves.toEqual(hostFailure("Invalid metadata value: values must be JSON-serializable"));
  expect(records.get(workspaceId)).toEqual(active);
  const archived = { ...active, archivedAt: now };
  records.set(workspaceId, archived);
  await expect(
    tools.executeTool("update_workspace", { metadata: { owner: "another" } }),
  ).resolves.toEqual(hostFailure(`Workspace ${workspaceId} is archived`));
  await expect(tools.executeTool("rename_workspace", { title: "renamed" })).rejects.toThrow(
    `Workspace ${workspaceId} is archived`,
  );
  expect(records.get(workspaceId)).toEqual(archived);
  expect(changes).toEqual([]);
});

test("archive warnings preserve an active workspace until a forced retry, whose result reports the leftover directory", async () => {
  const { options, tools, records } = workspaces();
  await tools.executeTool("create_workspace", { isolation: "managed", title: "Review" });
  const warnings = [
    { message: "Unsaved notes", code: "dirty" },
    { message: "Agent still active", code: "running" },
  ];
  const directoryLeftBehind = { path: projectPath, reason: "kept for review" };
  const archive = vi.fn<WorkspaceArchive["archive"]>(async (request) => {
    if (!request.force) return { status: "blocked", warnings };
    const current = records.get(workspaceId);
    if (!current) throw new Error("workspace unavailable");
    records.set(workspaceId, { ...current, archivedAt: now });
    return {
      status: "archived",
      archivedAt: now,
      archivedAgentIds: [workerId],
      archivedWorkspaceIds: [workspaceId],
      removedDirectory: false,
      directoryLeftBehind,
    };
  });
  const unused = async () => {
    throw new Error("unexpected archive operation");
  };
  const catalog = createPaseoToolCatalog({
    ...options,
    createWorkspaceArchive: () => ({ archive, inspect: unused, archiveSet: unused }),
  });
  const message = "Archive blocked:\n- Unsaved notes\n- Agent still active\nNothing was changed.";
  await expect(catalog.executeTool("archive_workspace", { workspaceId })).resolves.toEqual({
    isError: true,
    content: [{ type: "text", text: message }],
    structuredContent: { workspaceId, blocked: true, warnings, error: message },
  });
  expect(records.get(workspaceId)?.archivedAt).toBeNull();
  await expect(
    catalog.executeTool("archive_workspace", { workspaceId, force: true }),
  ).resolves.toEqual({
    content: [],
    structuredContent: {
      workspaceId,
      archivedAgentIds: [workerId],
      removedDirectory: false,
      directoryLeftBehind,
    },
  });
  const request = {
    requestId: "mcp:archive_workspace",
    actorAgentId: callerId,
    scope: { kind: "workspace", workspaceId },
  };
  expect(archive.mock.calls).toEqual([[request], [{ ...request, force: true }]]);
  await expect(
    catalog.executeTool("archive_workspace", { workspaceId, force: true }),
  ).rejects.toThrow(`Workspace not found: ${workspaceId}`);
  expect(archive).toHaveBeenCalledTimes(2);
});

async function messaging() {
  const host = memoryHost();
  vi.useFakeTimers({ now: new Date(now), toFake: ["Date", "setTimeout", "clearTimeout"] });
  const queue = createMemoryAgentMessageQueueStore();
  const dispatch = vi.fn<Parameters<typeof createAgentMessageDelivery>[0]["dispatch"]>(async () => {
    throw new Error("No dispatch while recipients are busy");
  });
  const delivery = createAgentMessageDelivery({
    store: queue,
    isRunning: () => true,
    canSteer: () => false,
    dispatch,
    onError: (error) => {
      throw error;
    },
  });
  const store = createMemoryAgentSubscriptionStore();
  const released: string[] = [];
  const subscriptions = createAgentSubscriptions({
    store,
    messages: () => delivery,
    callerIsActive: async () => true,
    serverId: localId,
    logger: host.deps.logger,
    hasLocalRootWork: (id) => delivery.hasPending(id),
    wasTurnTriggeredOnlyByNotificationFrom: () => false,
    async getLocalTargetInfo(id) {
      const target = host.agents.find((row) => row.id === id);
      return target
        ? {
            title: target.config.title ?? undefined,
            status: target.lifecycle,
            waitingOn: 0,
            archived: false,
            lastSettledTurnId: target.lastSettledTurnId ?? null,
          }
        : null;
    },
    async open(subscription, signal) {
      const buffer = createObservationBuffer(signal);
      return {
        next: buffer.next,
        async close() {
          buffer.dispose();
          released.push(subscription.targetAgentId);
        },
      };
    },
  });
  onTestFinished(async () => {
    try {
      await subscriptions.close();
      await delivery.close();
    } finally {
      vi.useRealTimers();
    }
  });
  await delivery.start();
  await subscriptions.start();
  const options = { agentMessages: () => delivery, agentSubscriptions: () => subscriptions };
  return {
    ...host,
    options,
    tools: host.catalog(options),
    store,
    subscriptions,
    queue,
    delivery,
    dispatch,
    released,
  };
}
const idleGuidance =
  "Subscribed. This agent is currently idle; you will be notified on future turns when it settles, errors, needs input, or closes while active. Call unsubscribe_agent to stop receiving updates.";
const activeGuidance =
  "Subscribed. This agent is currently active; you will be notified when it settles, errors, needs input, or closes. Call unsubscribe_agent to stop receiving updates.";
const subscribedGuidance =
  "You are subscribed to this agent and will be notified when it settles, errors, needs input, or closes while active. Updates reach you when your current turn ends, not before. If you need one sooner, use get_agent_status or get_agent_activity.";

test("subscription registration remembers the prior settled turn and rejects ambiguous removal without losing either watch", async () => {
  const { tools, store, subscriptions, released } = await messaging();
  await expect(tools.executeTool("subscribe_agent", { agentId: "AAAA" })).rejects.toThrow(
    "An agent cannot subscribe to itself",
  );
  const sub = { agentId: workerId, boundToParent: false, createdAt: now };
  const result = {
    content: [],
    structuredContent: {
      subscription: sub,
      targetStatus: "closed",
      targetWaitingOn: 0,
      guidance: idleGuidance,
    },
  };
  await expect(tools.executeTool("subscribe_agent", { agentId: "  BBBBBB  " })).resolves.toEqual(
    result,
  );
  await expect(tools.executeTool("subscribe_agent", { agentId: workerId })).resolves.toEqual(
    result,
  );
  expect(await store.list()).toMatchObject([
    {
      subscriberAgentId: callerId,
      targetAgentId: workerId,
      targetServerId: null,
      lastNotifiedTurnId: "previous-turn",
    },
  ]);
  await tools.executeTool("subscribe_agent", { agentId: peerId });
  await expect(tools.executeTool("unsubscribe_agent", { agentId: "BBBB" })).rejects.toThrow(
    `Agent ID prefix "BBBB" is ambiguous (${workerId}, ${peerId}). Pass a longer prefix or the full agent UUID.`,
  );
  await expect(tools.executeTool("list_agent_subscriptions", {})).resolves.toEqual({
    content: [],
    structuredContent: {
      subscriptions: [
        { ...sub, targetStatus: "closed", targetWaitingOn: 0, title: "Worker" },
        { ...sub, agentId: peerId, targetStatus: "closed", targetWaitingOn: 0, title: "Peer" },
      ],
    },
  });
  await expect(tools.executeTool("unsubscribe_agent", { agentId: "BBBBCC" })).resolves.toEqual({
    content: [],
    structuredContent: { agentId: peerId, unsubscribed: true },
  });
  await expect(tools.executeTool("unsubscribe_agent", { agentId: peerId })).resolves.toEqual({
    content: [],
    structuredContent: { agentId: peerId, unsubscribed: false },
  });
  expect(subscriptions.isSubscribed({ subscriberAgentId: callerId, targetAgentId: workerId })).toBe(
    true,
  );
  await subscriptions.close();
  expect(released.sort()).toEqual([workerId, peerId]);
  expect(await store.listBySubscriber(callerId)).toMatchObject([{ targetAgentId: workerId }]);
});

test("a failed prompt save leaves no phantom message; retry queues with the actual sender, falls back from steer and reports the existing subscription", async () => {
  const { tools, store, queue, delivery, dispatch } = await messaging();
  const prompt = { agentId: "BBBBBB", prompt: "Review chapter two", sessionMode: "plan" };
  vi.spyOn(queue, "enqueue").mockRejectedValueOnce(new Error("message store busy"));
  await expect(tools.executeTool("send_agent_prompt", prompt)).resolves.toEqual(
    hostFailure("message store busy"),
  );
  await expect(delivery.list(workerId)).resolves.toEqual({ held: false, items: [] });
  await expect(queue.listAll()).resolves.toEqual([]);
  const receipt = await tools.executeTool("send_agent_prompt", prompt);
  const { messageId } = z.object({ messageId: z.string().uuid() }).parse(receipt.structuredContent);
  const waitGuidance =
    'Queued, not delivered yet. The agent is working and reads your message when its current turn ends. If the message cannot wait, send a short follow-up with activeTurnBehavior "interrupt" (it stops the turn and starts a new one). This agent\'s provider cannot steer, so "steer" also waits until the current turn ends. The follow-up carries this message ahead of it, so do not send this message again.';
  const base = {
    success: true,
    deliveryStatus: "queued",
    activeTurnBehavior: "queue",
    status: "closed",
    serverId: localId,
  };
  expect(receipt).toEqual({
    content: [],
    structuredContent: {
      ...base,
      messageId,
      subscribed: false,
      guidance: `${waitGuidance} You are not subscribed to this agent and will not be notified automatically. Call subscribe_agent if you want lifecycle updates.`,
    },
  });
  await expect(tools.executeTool("subscribe_agent", { agentId: workerId })).resolves.toEqual({
    content: [],
    structuredContent: {
      subscription: { agentId: workerId, boundToParent: false, createdAt: now },
      targetStatus: "closed",
      targetWaitingOn: 0,
      guidance: activeGuidance,
    },
  });
  expect(await store.list()).toMatchObject([{ targetAgentId: workerId, lastNotifiedTurnId: null }]);
  const next = await tools.executeTool("send_agent_prompt", {
    ...prompt,
    prompt: "Also check references",
    activeTurnBehavior: "queue",
  });
  const nextId = z.object({ messageId: z.string().uuid() }).parse(next.structuredContent).messageId;
  expect(nextId).not.toBe(messageId);
  expect(next).toEqual({
    content: [],
    structuredContent: {
      ...base,
      messageId: nextId,
      subscribed: true,
      guidance: `${waitGuidance} ${subscribedGuidance}`,
    },
  });
  const common = {
    recipientId: workerId,
    attachments: [],
    source: { kind: "agent-message", agentId: callerId, title: "Reviewer" },
    sessionMode: "plan",
    unarchive: true,
    clearPendingPermissions: false,
    held: false,
    urgency: null,
    state: "queued",
    enqueuedAt: now,
  };
  await expect(queue.listByRecipient(workerId)).resolves.toEqual([
    { ...common, seq: 1, id: messageId, text: "Review chapter two" },
    { ...common, seq: 2, id: nextId, text: "Also check references" },
  ]);
  expect(dispatch.mock.calls).toEqual([]);
});

test("an agent update rejects reserved labels, resolves a stored UUID without case sensitivity, and stops a partial settings change before renaming", async () => {
  const { catalog, agentManager, records, worker } = memoryHost();
  const tools = catalog();
  const update = vi.spyOn(agentManager, "updateAgentMetadata").mockResolvedValue(undefined);
  await expect(
    tools.executeTool("update_agent", {
      agentId: workerId,
      labels: { "paseo.parent-agent-id": "other" },
    }),
  ).rejects.toThrow("Agent callers cannot write reserved Paseo labels: paseo.parent-agent-id");
  const mode = vi.spyOn(agentManager, "setAgentMode").mockResolvedValue(null);
  const model = vi
    .spyOn(agentManager, "setAgentModel")
    .mockRejectedValueOnce(new Error("model temporarily unavailable"))
    .mockResolvedValue(undefined);
  const thinking = vi.spyOn(agentManager, "setAgentThinkingOption").mockResolvedValue(null);
  const features = vi.spyOn(agentManager, "setAgentOptions").mockResolvedValue(undefined);
  const input = {
    agentId: workerId.toUpperCase(),
    name: "  Editor  ",
    labels: { chapter: "2" },
    settings: {
      modeId: "plan",
      model: "offline-review",
      thinkingOptionId: null,
      features: { plan_mode: true },
    },
  };
  const stored: StoredAgentRecord = {
    id: worker.id,
    provider: "codex",
    cwd: projectPath,
    labels: worker.labels,
    metadata: {},
    createdAt: now,
    updatedAt: now,
    lastStatus: "closed",
    archivedAt: now,
  };
  records.set(workerId, stored);
  await expect(tools.executeTool("update_agent", input)).rejects.toThrow(
    `Agent is archived: ${workerId}`,
  );
  expect(mode.mock.calls).toEqual([]);
  records.set(workerId, { ...stored, archivedAt: null });
  await expect(tools.executeTool("update_agent", input)).rejects.toThrow(
    "model temporarily unavailable",
  );
  expect(mode.mock.calls).toEqual([[workerId, "plan"]]);
  expect(thinking.mock.calls).toEqual([]);
  expect(features.mock.calls).toEqual([]);
  expect(update.mock.calls).toEqual([]);
  await expect(tools.executeTool("update_agent", input)).resolves.toEqual(success);
  expect(model.mock.calls).toEqual([
    [workerId, "offline-review"],
    [workerId, "offline-review"],
  ]);
  expect(thinking.mock.calls).toEqual([[workerId, null]]);
  expect(features.mock.calls).toEqual([[workerId, { plan_mode: true }]]);
  expect(update.mock.calls).toEqual([[workerId, { title: "Editor", labels: { chapter: "2" } }]]);
});

test("a caller sees only descendant permission cards and a failed response remains available for an explicit retry", async () => {
  const { catalog, agentManager, worker, agents } = memoryHost();
  const tools = catalog();
  for (const agent of agents)
    agent.pendingPermissions.set("approval", {
      id: "approval",
      provider: "codex",
      name: "Write",
      kind: "tool",
      input: { path: `/${agent.id}/draft` },
    });
  const cards = {
    content: [],
    structuredContent: {
      permissions: [
        {
          agentId: workerId,
          status: "closed",
          request: {
            id: "approval",
            provider: "codex",
            name: "Write",
            kind: "tool",
            input: { path: `/${workerId}/draft` },
          },
        },
      ],
    },
  };
  await expect(tools.executeTool("list_pending_permissions", {})).resolves.toEqual(cards);
  const respond = vi
    .spyOn(agentManager, "respondToPermission")
    .mockRejectedValueOnce(new Error("reply not accepted"))
    .mockImplementation(async (_id, requestId) => {
      worker.pendingPermissions.delete(requestId);
    });
  const answer = {
    agentId: workerId,
    requestId: "approval",
    response: { behavior: "deny", message: "keep draft" },
  };
  await expect(
    tools.executeTool("respond_to_permission", { ...answer, agentId: peerId }),
  ).rejects.toThrow(
    `Agent ${callerId} is not allowed to respond to permissions for agent ${peerId}: target must be a descendant agent`,
  );
  expect(respond.mock.calls).toEqual([]);
  await expect(tools.executeTool("respond_to_permission", answer)).rejects.toThrow(
    "reply not accepted",
  );
  await expect(tools.executeTool("list_pending_permissions", {})).resolves.toEqual(cards);
  await expect(tools.executeTool("respond_to_permission", answer)).resolves.toEqual(success);
  await expect(tools.executeTool("list_pending_permissions", {})).resolves.toEqual({
    content: [],
    structuredContent: { permissions: [] },
  });
  expect(respond.mock.calls).toEqual([
    [workerId, "approval", answer.response],
    [workerId, "approval", answer.response],
  ]);
});

test("voice-only invocation delivers progress until cancellation, releases the timer, and retries without stale notifications", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { catalog } = memoryHost();
  const started = latch();
  const canceled = new Error("playback canceled");
  const handler = vi
    .fn<NonNullable<ReturnType<NonNullable<PaseoToolHostDependencies["resolveSpeakHandler"]>>>>()
    .mockImplementationOnce(async ({ signal }) => {
      if (!signal) throw new Error("expected caller cancellation signal");
      started.open();
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    })
    .mockResolvedValue(undefined);
  const tools = catalog({
    voiceOnly: true,
    resolveSpeakHandler: (id) => (id === callerId ? handler : null),
  });
  expect([...tools.tools.keys()]).toEqual(["speak"]);
  await expect(tools.executeTool("send_agent_prompt", {})).rejects.toThrow(
    "Paseo tool not found: send_agent_prompt",
  );
  const progress = vi.fn<() => void>();
  const controller = new AbortController();
  const active = tools.executeTool(
    "speak",
    { text: "   Review ready   " },
    { signal: controller.signal, notifyProgress: progress },
  );
  await started.promise;
  await vi.advanceTimersByTimeAsync(20000);
  expect(progress).toHaveBeenCalledTimes(2);
  const rejection = expect(active).rejects.toBe(canceled);
  controller.abort(canceled);
  await rejection;
  await vi.advanceTimersByTimeAsync(10000);
  expect(progress).toHaveBeenCalledTimes(2);
  await expect(
    tools.executeTool("speak", { text: "retry" }, { notifyProgress: progress }),
  ).resolves.toEqual({ content: [], structuredContent: { ok: true } });
  expect(handler.mock.calls).toEqual([
    [{ callerAgentId: callerId, text: "Review ready", signal: controller.signal }],
    [{ callerAgentId: callerId, text: "retry" }],
  ]);
  expect(vi.getTimerCount()).toBe(0);
});

test("the automation permission exposes caller heartbeats separately from schedules; another caller cannot delete them", async () => {
  const { deps, catalog } = memoryHost();
  const fail = async () => {
    throw new Error("No workspace or provider may run");
  };
  const service = new ScheduleService({
    paseoHome: "/synthetic/unused",
    agentManager: deps.agentManager,
    agentStorage: deps.agentStorage,
    logger: deps.logger,
    createAgent: fail,
    createDirectoryWorkspace: fail,
    createPaseoWorktreeWorkspace: fail,
    archiveWorkspace: fail,
    runner: fail,
  });
  const rows = new Map<string, StoredSchedule>();
  const create = vi.spyOn(service, "createOrReplace").mockImplementation(async (input) => {
    const row: StoredSchedule = {
      id: `row-${rows.size + 1}`,
      status: "active",
      createdAt: now,
      updatedAt: now,
      nextRunAt: "2026-12-28T02:00:00.000Z",
      lastRunAt: null,
      pausedAt: null,
      expiresAt: null,
      maxRuns: input.maxRuns ?? null,
      runs: [],
      name: input.name ?? null,
      cadence: input.cadence,
      target: input.target,
      prompt: input.prompt,
    };
    rows.set(row.id, row);
    return row;
  });
  vi.spyOn(service, "inspect").mockImplementation(async (id) => {
    const row = rows.get(id);
    if (!row) throw new Error(`Unknown schedule ${id}`);
    return row;
  });
  vi.spyOn(service, "list").mockImplementation(async () => [...rows.values()]);
  const remove = vi.spyOn(service, "delete").mockImplementation(async (id) => {
    rows.delete(id);
  });
  const tools = catalog({
    scheduleService: service,
    allowedPermissions: new Set(["automation.manage"]),
  });
  expect(tools.getTool("create_heartbeat")).toMatchObject({
    group: "schedules",
    scope: "agent",
    permission: "automation.manage",
  });
  await expect(tools.executeTool("list_pending_permissions", {})).rejects.toThrow(
    "Paseo tool not found: list_pending_permissions",
  );
  const cadence = { type: "cron", expression: "0 2 * * *", timezone: "UTC" };
  const args = {
    prompt: "  Check review  ",
    cron: cadence.expression,
    timezone: "UTC",
    name: "  Check  ",
    maxRuns: 2,
  };
  const ping = await tools.executeTool("create_heartbeat", args);
  const common = { name: "Check", prompt: "Check review", cadence, maxRuns: 2 };
  const expected = {
    ...common,
    status: "active",
    createdAt: now,
    updatedAt: now,
    nextRunAt: "2026-12-28T02:00:00.000Z",
    lastRunAt: null,
    pausedAt: null,
    expiresAt: null,
  };
  expect(ping).toEqual({
    content: [],
    structuredContent: { ...expected, id: "row-1", target: { type: "agent", agentId: callerId } },
  });
  const inherited = {
    type: "new-agent",
    config: {
      provider: "codex",
      cwd: `${projectPath}/drafts`,
      modeId: "auto",
      model: "local-review",
      thinkingOptionId: "high",
      systemPrompt: "Review notes",
      providerOptions: { plan_mode: true },
      archiveOnFinish: false,
    },
  };
  await expect(
    tools.executeTool("create_schedule", { ...args, cwd: "./drafts", archiveOnFinish: false }),
  ).resolves.toEqual({
    content: [],
    structuredContent: { ...expected, id: "row-2", target: inherited },
  });
  const alternate = {
    type: "new-agent",
    config: {
      provider: "pi",
      cwd: projectPath,
      model: "offline",
      thinkingOptionId: "high",
      systemPrompt: "Review notes",
    },
  };
  await expect(
    tools.executeTool("create_schedule", { ...args, provider: "pi/offline" }),
  ).resolves.toEqual({
    content: [],
    structuredContent: { ...expected, id: "row-3", target: alternate },
  });
  expect(create.mock.calls).toEqual([
    [{ ...common, target: { type: "agent", agentId: callerId } }],
    [{ ...common, target: inherited }],
    [{ ...common, target: alternate }],
  ]);
  await expect(tools.executeTool("list_schedules", {})).resolves.toEqual({
    content: [],
    structuredContent: {
      schedules: [
        { ...expected, id: "row-2", target: inherited },
        { ...expected, id: "row-3", target: alternate },
      ],
    },
  });
  await expect(tools.executeTool("delete_schedule", { id: "row-1" })).rejects.toThrow(
    "Schedule not found: row-1",
  );
  await expect(tools.executeTool("delete_heartbeat", { id: "row-2" })).rejects.toThrow(
    "Heartbeat not found: row-2",
  );
  const peer = catalog({ callerAgentId: peerId, scheduleService: service });
  await expect(peer.executeTool("delete_heartbeat", { id: "row-1" })).rejects.toThrow(
    `Heartbeat row-1 does not belong to caller ${peerId}`,
  );
  expect(remove.mock.calls).toEqual([]);
  await expect(tools.executeTool("delete_heartbeat", { id: "row-1" })).resolves.toEqual(success);
  expect([...rows.keys()]).toEqual(["row-2", "row-3"]);
});

test("provider inspection rejects unavailable inventory before querying controls and retries inside the caller's locked directory", async () => {
  const { catalog, providerSnapshotManager, agentManager } = memoryHost();
  const tools = catalog({
    allowedPermissions: new Set(["daemon.read"]),
    resolveCallerContext: () => ({ lockedCwd: projectPath }),
  });
  const entry = { provider: "codex", label: "Offline", description: "In memory", enabled: true };
  const read = vi
    .spyOn(providerSnapshotManager, "getProvider")
    .mockResolvedValueOnce({ ...entry, enabled: false, status: "unavailable" })
    .mockResolvedValueOnce({ ...entry, status: "error", error: "inventory rebuilding" })
    .mockResolvedValue({ ...entry, status: "ready" });
  const draft = vi.spyOn(agentManager, "listDraftControls").mockResolvedValue({
    controls: [
      { type: "toggle", key: "plan_mode", label: "Plan" },
      {
        type: "select",
        key: "speed",
        label: "Speed",
        defaultValue: "normal",
        choices: [
          { value: "normal", label: "Normal" },
          { value: "fast", label: "Fast" },
        ],
      },
    ],
    options: { plan_mode: true, speed: "fast" },
  });
  const args = {
    provider: "codex/original",
    cwd: "/unrelated",
    settings: {
      model: "override",
      modeId: "auto",
      thinkingOptionId: "high",
      features: { plan_mode: true },
    },
  };
  await expect(tools.executeTool("inspect_provider", args)).rejects.toThrow(
    "Provider 'codex' is disabled",
  );
  await expect(tools.executeTool("inspect_provider", args)).rejects.toThrow("inventory rebuilding");
  expect(draft.mock.calls).toEqual([]);
  await expect(tools.executeTool("inspect_provider", args)).resolves.toEqual({
    content: [],
    structuredContent: {
      ...entry,
      status: "available",
      modes: [],
      selectedModel: "override",
      features: [
        { type: "toggle", id: "plan_mode", label: "Plan", value: true },
        {
          type: "select",
          id: "speed",
          label: "Speed",
          value: "fast",
          options: [
            { id: "normal", label: "Normal", isDefault: true },
            { id: "fast", label: "Fast" },
          ],
        },
      ],
    },
  });
  expect(read.mock.calls).toEqual(
    Array.from({ length: 3 }, () => [{ provider: "codex", cwd: projectPath, wait: true }]),
  );
  expect(draft.mock.calls).toEqual([
    [
      {
        provider: "codex",
        cwd: projectPath,
        modeId: "auto",
        model: "override",
        thinkingOptionId: "high",
        providerOptions: { plan_mode: true },
      },
    ],
  ]);
});

const destination = "srv-library";
const remoteCwd = "/synthetic/library";
const remoteWorkspace = "wks_library";
function routedHost() {
  // Never connect this port. All SDK operations used by the tools are in-memory replies.
  const client = new DaemonClient({
    url: "ws://in-memory.invalid/ws",
    clientId: "tool-host",
    transportFactory: () => {
      throw new Error("unexpected transport");
    },
  });
  onTestFinished(async () => {
    await client.close();
  });
  const routes: string[] = [];
  const hosts: ToolHosts = {
    directory: async () => ({
      self: { serverId: localId, label: "Local" },
      hosts: [
        {
          registrationId: "library-1",
          serverId: destination,
          label: "Library",
          remark: "Book desk",
          enabled: true,
          status: "online",
          source: { id: "client:library", key: destination },
          targetDescription: "memory",
          metadata: {},
          lastOnlineAt: null,
          nextRetryAt: null,
          error: null,
        },
      ],
    }),
    use: async (id, action) => {
      if (id !== destination) throw new Error("Unknown in-memory host");
      routes.push(id);
      return action(client);
    },
  };
  const snapshot = buildStoredAgentPayload(
    {
      id: workerId,
      provider: "codex",
      cwd: remoteCwd,
      workspaceId: remoteWorkspace,
      createdAt: now,
      updatedAt: now,
      metadata: {},
      labels: {},
      lastStatus: "idle",
      lastModeId: "auto",
    },
    ["codex"],
    (_provider, own) => own ?? {},
  );
  const workspace = WorkspaceDescriptorPayloadSchema.parse({
    id: remoteWorkspace,
    projectId: null,
    projectDisplayName: null,
    projectRootPath: null,
    workspaceDirectory: remoteCwd,
    projectKind: null,
    workspaceKind: "directory",
    name: "Library",
    status: "done",
    activityAt: now,
    gitRuntime: null,
    githubRuntime: null,
  });
  const lookup = vi.spyOn(client, "findWorkspace").mockResolvedValue(workspace);
  const create = vi.spyOn(client, "createAgent").mockResolvedValue(snapshot);
  const fetch = vi
    .spyOn(client, "fetchAgent")
    .mockResolvedValue({ agent: snapshot, project: null });
  const send = vi.spyOn(client, "sendMessage").mockResolvedValue({
    deliveryStatus: "queued",
    activeTurnBehavior: "queue",
    messageId: "queued-remote",
    guidance: "Waiting for editor.",
  });
  return { hosts: () => hosts, lookup, create, fetch, send, routes, snapshot };
}

test("remote creation subscribes only after acknowledgment, preserves parent routing and keeps a detached recipient independent", async () => {
  const { catalog, options, store } = await messaging();
  const remote = routedHost();
  const tools = catalog({ ...options, hosts: remote.hosts });
  const create = {
    serverId: "Book desk",
    workspaceId: remoteWorkspace,
    provider: "codex/reviewer",
    initialPrompt: "  Review notes  ",
    title: "  Editor  ",
    labels: { project: "book" },
  };
  remote.lookup.mockResolvedValueOnce(null);
  await expect(tools.executeTool("create_agent", create)).resolves.toEqual(
    hostFailure(`Workspace ${remoteWorkspace} not found`, destination),
  );
  expect(remote.create.mock.calls).toEqual([]);
  await expect(store.list()).resolves.toEqual([]);
  const response = {
    type: "codex",
    cwd: remoteCwd,
    workspaceId: remoteWorkspace,
    currentModeId: "auto",
    availableModes: [],
    status: "idle",
    serverId: destination,
  };
  const guidance =
    "You have a durable subscription to this agent and will be notified when it settles (idle with no active work or PR watches), errors, needs input, or closes while active. Updates reach you when your current turn ends, not before. If you need one sooner, use get_agent_status or get_agent_activity. Call unsubscribe_agent to stop receiving updates.";
  await expect(tools.executeTool("create_agent", create)).resolves.toEqual({
    content: [],
    structuredContent: {
      ...response,
      agentId: workerId,
      detached: false,
      subscribed: true,
      guidance,
    },
  });
  remote.create.mockResolvedValueOnce({ ...remote.snapshot, id: peerId });
  await expect(tools.executeTool("create_agent", { ...create, detached: true })).resolves.toEqual({
    content: [],
    structuredContent: {
      ...response,
      agentId: peerId,
      detached: true,
      subscribed: false,
      guidance:
        "Creation acknowledged. You are not subscribed to this agent; call subscribe_agent if you want lifecycle updates, or check with get_agent_status/get_agent_activity.",
    },
  });
  const request = {
    config: {
      provider: "codex",
      model: "reviewer",
      cwd: remoteCwd,
      title: "Editor",
      modeId: "auto",
    },
    workspaceId: remoteWorkspace,
    initialPrompt: "Review notes",
  };
  expect(remote.create.mock.calls).toEqual([
    [
      {
        ...request,
        labels: {
          project: "book",
          "paseo.parent-agent-id": callerId,
          "paseo.parent-server-id": localId,
        },
      },
    ],
    [{ ...request, labels: { project: "book" } }],
  ]);
  expect(await store.list()).toMatchObject([
    {
      subscriberAgentId: callerId,
      targetAgentId: workerId,
      targetServerId: destination,
      boundToParent: true,
    },
  ]);
  expect(remote.routes).toEqual([destination, destination, destination]);
});

test("remote subscriptions use local waiting state, scope identical agent IDs by host and permit offline removal without another fetch", async () => {
  const { catalog, options, store } = await messaging();
  const remote = routedHost();
  const tools = catalog({ ...options, hosts: remote.hosts });
  const target = { agentId: "BBBBBB", serverId: "Library" };
  remote.fetch.mockResolvedValueOnce({
    agent: { ...remote.snapshot, waitingOn: 3, localWaitingOn: 0 },
    project: null,
  });
  await tools.executeTool("subscribe_agent", { agentId: workerId });
  await expect(tools.executeTool("subscribe_agent", target)).resolves.toEqual({
    content: [],
    structuredContent: {
      subscription: {
        agentId: workerId,
        serverId: destination,
        boundToParent: false,
        createdAt: now,
      },
      targetStatus: "idle",
      targetWaitingOn: 3,
      guidance: idleGuidance,
    },
  });
  expect(await store.get(callerId, workerId, destination)).toMatchObject({
    lastNotifiedTurnId: `remote:${now}`,
  });
  expect(await store.get(callerId, workerId, null)).toMatchObject({
    lastNotifiedTurnId: "previous-turn",
  });
  const prompt = {
    ...target,
    prompt: "Continue",
    activeTurnBehavior: "queue",
    sessionMode: "plan",
  };
  remote.fetch.mockRejectedValueOnce(new Error("preflight offline"));
  await expect(tools.executeTool("send_agent_prompt", prompt)).resolves.toEqual(
    hostFailure("preflight offline", destination),
  );
  expect(remote.send.mock.calls).toEqual([]);
  await expect(tools.executeTool("send_agent_prompt", prompt)).resolves.toEqual({
    content: [],
    structuredContent: {
      success: true,
      serverId: destination,
      status: "idle",
      messageId: "queued-remote",
      deliveryStatus: "queued",
      activeTurnBehavior: "queue",
      subscribed: true,
      guidance: `Waiting for editor. ${subscribedGuidance}`,
    },
  });
  expect(remote.send.mock.calls).toEqual([
    [
      workerId,
      "Continue",
      {
        sourceAgentId: callerId,
        sourceAgentServerId: localId,
        activeTurnBehavior: "queue",
        sessionMode: "plan",
      },
    ],
  ]);
  remote.fetch.mockRejectedValue(new Error("no connection available"));
  await expect(tools.executeTool("unsubscribe_agent", target)).resolves.toEqual({
    content: [],
    structuredContent: { agentId: workerId, serverId: destination, unsubscribed: true },
  });
  expect(remote.fetch).toHaveBeenCalledTimes(3);
  expect(await store.list()).toMatchObject([{ targetAgentId: workerId, targetServerId: null }]);
});

test("a locked caller rejects host crossing and unsafe handoff names before any file or host access", async () => {
  const { catalog } = memoryHost();
  const remote = routedHost();
  const tools = catalog({
    hosts: remote.hosts,
    resolveCallerContext: () => ({ lockedCwd: projectPath }),
  });
  const target = { serverId: "Book desk", agentId: workerId };
  const handoff = { ...target, prompt: "Review", sourcePath: "notes.txt" };
  await expect(
    tools.executeTool("send_file_to_agent", { ...handoff, fileName: "../notes.txt" }),
  ).rejects.toThrow("fileName must be a file name, not a path");
  const restricted = "This caller is restricted to its local working directory";
  await expect(tools.executeTool("send_file_to_agent", handoff)).rejects.toThrow(restricted);
  await expect(tools.executeTool("subscribe_agent", target)).rejects.toThrow(restricted);
  await expect(
    tools.executeTool("send_agent_prompt", { ...target, prompt: "Review" }),
  ).resolves.toEqual(hostFailure(restricted, destination));
  expect(remote.routes).toEqual([]);
  expect(remote.fetch.mock.calls).toEqual([]);
  expect(remote.send.mock.calls).toEqual([]);
});
