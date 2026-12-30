import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { createTempDirSync } from "../../../test-utils/temp-dir.js";
import { createTestProjectConfigStore } from "../../../test-utils/project-config-store.js";
import {
  createPersistedWorkspaceRecord,
  createPersistedProjectRecord,
  type PersistedWorkspaceRecord,
} from "../../workspace-registry.js";
import { AgentManager, type ManagedAgent } from "../agent-manager.js";
import type { AgentSession } from "../agent-sdk-types.js";
import { AgentStorage } from "../agent-storage.js";
import { ProviderSnapshotManager } from "../provider-snapshot-manager.js";
import { parseAgentMessage } from "../agent-messages/envelope.js";
import {
  createAgentSubscriptions,
  createMemoryAgentSubscriptionStore,
} from "../agent-subscriptions/index.js";
import { createObservationBuffer } from "../agent-subscriptions/internal/observation-buffer.js";
import { createPaseoToolCatalog, type PaseoToolHostDependencies } from "./paseo-tools.js";

const now = "2026-12-01T00:00:00.000Z";
const serverId = "memory";
const owner = { clientId: "editor-1", clientName: "Editor" };
const callerId = "aaaa1111-0000-4000-8000-000000000001";
const childId = "bbbb1111-0000-4000-8000-000000000002";
const root = "/synthetic/notes";
const projectId = "notes-project";
const project = createPersistedProjectRecord({
  projectId,
  rootPath: root,
  kind: "git",
  displayName: "Notes",
  createdAt: now,
  updatedAt: now,
});
const create = {
  provider: "codex/review",
  title: "  Reviewer  ",
  initialPrompt: "  /goal pause  ",
};

function failed(error: string) {
  const failure = { serverId, error };
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(failure) }],
    structuredContent: failure,
  };
}

function agent(id: string): ManagedAgent {
  const unexpected = () => {
    throw new Error("Unexpected provider invocation");
  };
  const session: AgentSession = {
    id,
    provider: "codex",
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: false,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: true,
    },
    run: unexpected,
    startTurn: unexpected,
    subscribe: unexpected,
    streamHistory: unexpected,
    getRuntimeInfo: async () => ({ provider: "codex", sessionId: id }),
    getAvailableModes: async () => [],
    getCurrentMode: async () => "auto",
    setMode: unexpected,
    getPendingPermissions: () => [],
    respondToPermission: unexpected,
    describePersistence: () => null,
    interrupt: unexpected,
    close: async () => {},
  };
  return {
    id,
    provider: session.provider,
    cwd: root,
    workspaceId: "main",
    createdBy: owner,
    lifecycle: "idle",
    session,
    activeForegroundTurnId: null,
    capabilities: session.capabilities,
    config: {
      provider: "codex",
      cwd: root,
      title: "Editor",
      providerOptions: { plan_mode: true, service_tier: "default" },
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
function host() {
  const logger = createTestLogger();
  const agentManager = new AgentManager({ logger });
  const agentStorage = new AgentStorage("/synthetic/not-opened", logger);
  const providerSnapshotManager = new ProviderSnapshotManager({ logger });
  onTestFinished(async () => {
    await providerSnapshotManager.shutdown();
  });
  const records = new Map<string, PersistedWorkspaceRecord>();
  const registry: NonNullable<PaseoToolHostDependencies["workspaceRegistry"]> = {
    get: async (id) => records.get(id) ?? null,
    listActive: async () => [...records.values()].filter((w) => w.archivedAt === null),
    upsert: async (row) => {
      records.set(row.workspaceId, row);
    },
    update: async (id, mutate) => {
      const existing = records.get(id);
      if (!existing) return null;
      const next = mutate(existing);
      records.set(id, next);
      return next;
    },
  };
  const caller = agent(callerId);
  const agents = new Map<string, ManagedAgent>();
  vi.spyOn(agentManager, "getAgent").mockImplementation((id) => agents.get(id) ?? null);
  vi.spyOn(agentManager, "listAgents").mockImplementation(() => [...agents.values()]);
  vi.spyOn(agentManager, "canSteer").mockReturnValue(false);
  vi.spyOn(agentStorage, "get").mockResolvedValue(null);
  vi.spyOn(agentStorage, "listActive").mockResolvedValue([]);
  const resolve = vi
    .spyOn(providerSnapshotManager, "resolveCreateConfig")
    .mockImplementation(async (input) => ({
      modeId: input.requestedMode ?? "auto",
      providerOptions: input.providerOptions,
    }));
  const launch = vi
    .spyOn(agentManager, "createAgent")
    .mockImplementation(async (config, _id, options) => {
      const child = agent(childId);
      child.config = config;
      child.provider = config.provider;
      child.cwd = config.cwd;
      child.workspaceId = options.workspaceId;
      child.currentModeId = config.modeId ?? null;
      child.labels = options.labels ?? {};
      agents.set(child.id, child);
      return child;
    });
  // Keep the initial command at the manager boundary; no provider receives it.
  const dispatch = vi.spyOn(agentManager, "tryRunOutOfBand").mockResolvedValue(true);
  const mint = vi
    .fn<NonNullable<PaseoToolHostDependencies["ensureWorkspaceForCreate"]>>()
    .mockResolvedValue("minted");
  const worktree = vi.fn<NonNullable<PaseoToolHostDependencies["createPaseoWorktree"]>>();
  const projectLookup = vi.fn(async (id: string) => (id === projectId ? project : null));
  const options: PaseoToolHostDependencies = {
    logger,
    agentManager,
    agentStorage,
    providerSnapshotManager,
    serverId,
    projectConfigStore: createTestProjectConfigStore(),
    workspaceRegistry: registry,
    projectRegistry: { get: projectLookup, list: async () => [project] },
    listActiveWorkspaces: () => registry.listActive(),
    ensureWorkspaceForCreate: mint,
    createPaseoWorktree: worktree,
    paseoHome: "/synthetic/home",
    worktreesRoot: "/synthetic/trees",
  };
  function catalog(overrides: Partial<PaseoToolHostDependencies> = {}) {
    if (overrides.callerAgentId === callerId) agents.set(callerId, caller);
    return createPaseoToolCatalog({ ...options, ...overrides });
  }
  return {
    catalog,
    caller,
    records,
    launch,
    mint,
    dispatch,
    resolve,
    worktree,
    projectLookup,
    logger,
  };
}

function checkout(workspaceId: string, cwd: string) {
  return createPersistedWorkspaceRecord({
    workspaceId,
    cwd,
    projectId,
    kind: "local_checkout",
    displayName: workspaceId,
    branch: "main",
    createdAt: now,
    updatedAt: now,
  });
}

const topGuidance =
  "Creation acknowledged. Observe completion using get_agent_status/get_agent_activity or SDK/RPC subscriptions and wait APIs.";
const independentGuidance =
  "Creation acknowledged. You are not subscribed to this agent; call subscribe_agent if you want lifecycle updates, or check with get_agent_status/get_agent_activity.";
function created(
  cwd: string,
  workspaceId: string,
  detached: boolean,
  mode: string,
  guidance: string,
) {
  return {
    content: [],
    structuredContent: {
      serverId,
      agentId: childId,
      type: "codex",
      status: "idle",
      cwd,
      workspaceId,
      currentModeId: mode,
      availableModes: [],
      detached,
      subscribed: false,
      guidance,
    },
  };
}

test("top-level admission failures return a host error without launching; retry provisions the workspace before accepting its first prompt", async () => {
  const { catalog, mint, launch, dispatch, resolve } = host();
  const tools = catalog();
  mint.mockRejectedValueOnce(new Error("workspace quota reached"));
  await expect(tools.executeTool("create_agent", create)).resolves.toEqual(
    failed("workspace quota reached"),
  );
  expect(resolve.mock.calls).toEqual([]);
  expect(launch.mock.calls).toEqual([]);
  expect(dispatch.mock.calls).toEqual([]);
  await expect(tools.executeTool("create_agent", create)).resolves.toEqual(
    created(process.cwd(), "minted", false, "auto", topGuidance),
  );
  const placement = [
    process.cwd(),
    { prompt: "/goal pause" },
    { background: undefined, callerWorkspaceId: undefined },
  ];
  expect(mint.mock.calls).toEqual([placement, placement]);
  expect(launch.mock.calls).toMatchObject([
    [
      { cwd: process.cwd(), title: "Reviewer", provider: "codex", model: "review", modeId: "auto" },
      undefined,
      { workspaceId: "minted", background: false },
    ],
  ]);
  expect(dispatch.mock.calls.map(([id, prompt]) => [id, prompt])).toEqual([
    [childId, "/goal pause"],
  ]);
});

test("legacy top-level directory placement carries explicit settings through normalization without leaking a partial relationship", async () => {
  const { catalog, mint, launch, resolve } = host();
  const tools = catalog();
  const relationship = { kind: "detached" };
  await expect(tools.executeTool("create_agent", { ...create, relationship })).resolves.toEqual(
    failed("relationship and workspace must be provided together"),
  );
  await expect(tools.executeTool("create_agent", { ...create, cwd: " " })).resolves.toEqual(
    failed("cwd is required for legacy top-level create_agent calls"),
  );
  await expect(
    tools.executeTool("create_agent", {
      ...create,
      relationship: { kind: "subagent" },
      workspace: { kind: "current" },
    }),
  ).resolves.toEqual(failed("relationship subagent requires an agent-scoped tool session"));
  await expect(
    tools.executeTool("create_agent", { ...create, relationship, workspace: { kind: "current" } }),
  ).resolves.toEqual(failed("workspace current requires an agent-scoped tool session"));
  expect(mint.mock.calls).toEqual([]);
  const features = { plan_mode: true };
  await expect(
    tools.executeTool("create_agent", {
      ...create,
      cwd: root,
      mode: "review",
      thinking: "high",
      features,
      settings: { systemPrompt: "  Check spelling  ", modeId: "draft" },
    }),
  ).resolves.toEqual(created(root, "minted", true, "review", topGuidance));
  expect(mint.mock.calls).toEqual([[root, { prompt: "/goal pause" }, {}]]);
  expect(resolve.mock.calls).toEqual([
    [
      {
        provider: "codex",
        cwd: root,
        parent: null,
        requestedMode: "review",
        providerOptions: features,
        unattended: false,
      },
    ],
  ]);
  expect(launch.mock.calls).toMatchObject([
    [
      {
        provider: "codex",
        model: "review",
        title: "Reviewer",
        cwd: root,
        systemPrompt: "Check spelling",
        modeId: "review",
        thinkingOptionId: "high",
        providerOptions: features,
      },
      undefined,
      { workspaceId: "minted" },
    ],
  ]);
});

test("a locked caller rejects an outside workspace before provider resolution and accepts an owned nested checkout without minting", async () => {
  const { catalog, records, mint, launch, resolve } = host();
  const tools = catalog({
    callerAgentId: callerId,
    resolveCallerContext: () => ({ lockedCwd: root }),
  });
  const args = { ...create, workspaceId: "review", detached: true };
  await expect(tools.executeTool("create_agent", args)).resolves.toEqual(
    failed("Workspace review not found"),
  );
  records.set("review", checkout("review", `${root}-other`));
  await expect(tools.executeTool("create_agent", args)).resolves.toEqual(
    failed("Workspace review is outside the allowed cwd"),
  );
  expect(resolve.mock.calls).toEqual([]);
  records.set("review", {
    ...checkout("review", `${root}/nested`),
    createdBy: { clientId: "archive", clientName: "Librarian" },
  });
  await expect(tools.executeTool("create_agent", args)).resolves.toEqual(
    created(root, "review", true, "auto", independentGuidance),
  );
  expect(launch.mock.calls).toMatchObject([
    [
      { cwd: root },
      undefined,
      {
        workspaceId: "review",
        createdBy: { clientId: "archive", clientName: "Librarian", virtual: true },
      },
    ],
  ]);
  expect(mint.mock.calls).toEqual([]);
});

test("agent-scoped creation inherits provider defaults and parent labels while a detached legacy placement gets its own virtual owner", async () => {
  const { catalog, caller, launch, dispatch, mint } = host();
  caller.background = true;
  const tools = catalog({
    callerAgentId: callerId,
    resolveCallerContext: () => ({ childAgentDefaultLabels: { topic: "default", team: "docs" } }),
  });
  const args = {
    ...create,
    subscribe: false,
    labels: { topic: "review" },
    settings: { features: { plan_mode: false }, systemPrompt: "  Verify links  " },
  };
  await expect(tools.executeTool("create_agent", args)).resolves.toEqual(
    created(root, "main", false, "auto", independentGuidance),
  );
  expect(mint.mock.calls).toEqual([]);
  expect(launch.mock.calls[0]).toMatchObject([
    {
      cwd: root,
      systemPrompt: "Verify links",
      providerOptions: { plan_mode: false, service_tier: "default" },
    },
    undefined,
    { workspaceId: "main", background: true },
  ]);
  expect(launch.mock.calls[0]?.[2].labels).toEqual({
    topic: "review",
    team: "docs",
    "paseo.parent-agent-id": callerId,
    "paseo.parent-server-id": serverId,
  });
  const prompt = dispatch.mock.calls[0]?.[1];
  if (typeof prompt !== "string") throw new Error("Expected a serialized agent message");
  expect(parseAgentMessage(prompt)).toMatchObject({
    text: "/goal pause",
    source: { kind: "agent-message", agentId: callerId, title: "Editor" },
  });
  const path = `${root}/new`;
  await expect(
    tools.executeTool("create_agent", {
      ...args,
      relationship: { kind: "detached" },
      workspace: { kind: "create", source: { kind: "directory", path } },
      background: false,
    }),
  ).resolves.toEqual(created(path, "minted", true, "auto", independentGuidance));
  expect(mint.mock.calls).toEqual([
    [
      path,
      { prompt: "/goal pause" },
      { background: true, callerWorkspaceId: "main", createdBy: { ...owner, virtual: true } },
    ],
  ]);
  expect(launch.mock.calls[1]?.[2]).toEqual({
    background: false,
    workspaceId: "minted",
    createdBy: { ...owner, virtual: true },
    labels: { topic: "review", team: "docs" },
  });
  expect(caller.config.providerOptions).toEqual({ plan_mode: true, service_tier: "default" });
});

test("subscription admission precedes the first command and is rolled back on dispatch failure before explicit retry", async () => {
  const { catalog, logger, dispatch } = host();
  const store = createMemoryAgentSubscriptionStore();
  const released: string[] = [];
  const subscriptions = createAgentSubscriptions({
    store,
    serverId,
    logger,
    callerIsActive: async () => true,
    hasLocalRootWork: () => false,
    wasTurnTriggeredOnlyByNotificationFrom: () => false,
    messages: () => ({
      enqueue: async () => {
        throw new Error("Unexpected delivery");
      },
      hasPending: () => false,
      onEnqueued: () => () => {},
      onChange: () => () => {},
    }),
    getLocalTargetInfo: async () => ({
      status: "idle",
      waitingOn: 0,
      archived: false,
      lastSettledTurnId: null,
    }),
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
    await subscriptions.close();
  });
  await subscriptions.start();
  const tools = catalog({ callerAgentId: callerId, agentSubscriptions: () => subscriptions });
  const edge = { subscriberAgentId: callerId, targetAgentId: childId };
  const active: boolean[] = [];
  dispatch.mockImplementation(async () => {
    active.push(subscriptions.isSubscribed(edge));
    if (active.length === 1) throw new Error("command refused");
    return true;
  });
  const args = { ...create, relationship: { kind: "subagent" }, workspace: { kind: "current" } };
  await expect(tools.executeTool("create_agent", args)).resolves.toEqual(failed("command refused"));
  expect(active).toEqual([true]);
  expect(await store.list()).toEqual([]);
  expect(released).toEqual([childId]);
  await expect(tools.executeTool("create_agent", args)).resolves.toMatchObject({
    content: [],
    structuredContent: {
      agentId: childId,
      serverId,
      workspaceId: "main",
      detached: false,
      subscribed: true,
      status: "idle",
    },
  });
  expect(active).toEqual([true, true]);
  expect(await store.list()).toMatchObject([{ ...edge, boundToParent: true }]);
  await subscriptions.close();
  expect(released).toEqual([childId, childId]);
});

test("local adoption rejects missing paths and worktree options before provisioning, then preserves normalized metadata and virtual ownership", async () => {
  const { catalog, caller, records, worktree } = host();
  const path = createTempDirSync("wave201-virtual-adoption-");
  caller.background = true;
  const provision = vi.fn<NonNullable<PaseoToolHostDependencies["createDirectoryWorkspace"]>>(
    async (cwd, title, projectKey, context) =>
      createPersistedWorkspaceRecord({
        cwd,
        workspaceId: "local",
        projectId: projectKey ?? null,
        kind: "directory",
        displayName: "local",
        title,
        metadata: context?.metadata,
        background: context?.background,
        createdAt: now,
        updatedAt: now,
      }),
  );
  const tools = catalog({ callerAgentId: callerId, createDirectoryWorkspace: provision });
  const args = {
    isolation: "local",
    projectId,
    title: "  Review  ",
    metadata: { body: "summary", obsolete: null },
    path,
  };
  const missing = join(path, "absent");
  await expect(tools.executeTool("create_workspace", { ...args, path: missing })).resolves.toEqual(
    failed(`Directory not found: ${missing}`),
  );
  await expect(
    tools.executeTool("create_workspace", { ...args, branch: "forbidden" }),
  ).resolves.toEqual(failed("Worktree options require isolation worktree"));
  expect(provision.mock.calls).toEqual([]);
  expect(records.size).toBe(0);
  const createdBy = { ...owner, virtual: true };
  await expect(tools.executeTool("create_workspace", args)).resolves.toEqual({
    content: [],
    structuredContent: {
      serverId,
      workspaceId: "local",
      parentWorkspaceId: null,
      projectId,
      cwd: path,
      isolation: "local",
      kind: "directory",
      title: "Review",
      background: true,
      createdBy,
      metadata: { body: "summary" },
    },
  });
  expect(provision.mock.calls).toEqual([
    [
      path,
      "Review",
      projectId,
      { background: true, callerWorkspaceId: "main", createdBy, metadata: { body: "summary" } },
    ],
  ]);
  expect(records.get("local")).toMatchObject({
    cwd: path,
    title: "Review",
    createdBy,
    background: true,
    metadata: { body: "summary" },
  });
  expect(worktree.mock.calls).toEqual([]);
});

function worktreeResult(branchName: string) {
  const cwd = `/synthetic/trees/${branchName}`;
  const workspace = createPersistedWorkspaceRecord({
    workspaceId: `ws-${branchName}`,
    cwd,
    kind: "worktree",
    displayName: branchName,
    branch: branchName,
    baseBranch: "main",
    projectId,
    createdAt: now,
    updatedAt: now,
    title: "Review",
  });
  return { workspace, repoRoot: root, worktree: { branchName, worktreePath: cwd }, created: true };
}

test("project-only PR checkout retries a rejected forge request without publishing a workspace until the checkout is admitted", async () => {
  const { catalog, records, projectLookup, worktree } = host();
  const tools = catalog({ callerAgentId: callerId });
  const args = {
    isolation: "worktree",
    projectId,
    mode: "checkout-pr",
    prNumber: 41,
    forge: "  gitlab  ",
    worktreeSlug: "  review-41  ",
    title: "Review",
  };
  const result = worktreeResult("review-41");
  worktree.mockRejectedValueOnce(new Error("change request unavailable")).mockResolvedValueOnce({
    ...result,
    intent: {
      kind: "checkout-change-request",
      forge: "gitlab",
      changeRequestNumber: 41,
      headRef: "topic",
      baseRefName: "main",
    },
  });
  await expect(
    tools.executeTool("create_workspace", { ...args, projectId: "absent" }),
  ).resolves.toEqual(failed("Project not found: absent"));
  expect(worktree.mock.calls).toEqual([]);
  await expect(tools.executeTool("create_workspace", args)).resolves.toEqual(
    failed("change request unavailable"),
  );
  expect(records.size).toBe(0);
  const createdBy = { ...owner, virtual: true };
  await expect(tools.executeTool("create_workspace", args)).resolves.toEqual({
    content: [],
    structuredContent: {
      serverId,
      workspaceId: "ws-review-41",
      parentWorkspaceId: null,
      projectId,
      cwd: "/synthetic/trees/review-41",
      isolation: "worktree",
      kind: "worktree",
      title: "Review",
      background: false,
      createdBy,
      metadata: {},
    },
  });
  const expected = {
    cwd: root,
    projectId,
    action: "checkout",
    checkoutSource: { kind: "change_request", forge: "gitlab", number: 41 },
    worktreeSlug: "review-41",
    title: "Review",
    paseoHome: "/synthetic/home",
    worktreesRoot: "/synthetic/trees",
    callerWorkspaceId: "main",
    createdBy,
  };
  expect(worktree.mock.calls).toEqual([[expected], [expected]]);
  expect(projectLookup.mock.calls).toEqual([["absent"], [projectId], [projectId]]);
  expect([...records.values()]).toEqual([{ ...result.workspace, createdBy }]);
});

test("branch checkout and branch-off route different refs; conflicting selectors never reach the worktree service", async () => {
  const { catalog, worktree, projectLookup } = host();
  const tools = catalog();
  const base = { isolation: "worktree", path: root, projectId, title: "Review" };
  const existing = { ...base, mode: "checkout-branch", branch: " feature " };
  await expect(
    tools.executeTool("create_workspace", { ...base, mode: "checkout-branch" }),
  ).resolves.toEqual(failed("branch is required for checkout-branch mode"));
  await expect(
    tools.executeTool("create_workspace", { ...existing, baseBranch: "main" }),
  ).resolves.toEqual(
    failed("branchName, baseBranch, prNumber, and forge are not valid for checkout-branch mode"),
  );
  await expect(
    tools.executeTool("create_workspace", { ...base, mode: "checkout-pr" }),
  ).resolves.toEqual(failed("prNumber is required for checkout-pr mode"));
  await expect(
    tools.executeTool("create_workspace", {
      ...base,
      mode: "checkout-pr",
      prNumber: 3,
      branch: "other",
    }),
  ).resolves.toEqual(
    failed("branchName, baseBranch, and branch are not valid for checkout-pr mode"),
  );
  await expect(
    tools.executeTool("create_workspace", { ...base, branch: "feature" }),
  ).resolves.toEqual(failed("branch, prNumber, and forge require a checkout mode"));
  expect(worktree.mock.calls).toEqual([]);
  worktree
    .mockResolvedValueOnce({
      ...worktreeResult("feature"),
      intent: { kind: "checkout-branch", branchName: "feature" },
    })
    .mockResolvedValueOnce({
      ...worktreeResult("review"),
      intent: { kind: "branch-off", branchName: "review", baseBranch: "main" },
    });
  await expect(tools.executeTool("create_workspace", existing)).resolves.toMatchObject({
    content: [],
    structuredContent: {
      serverId,
      workspaceId: "ws-feature",
      cwd: "/synthetic/trees/feature",
      isolation: "worktree",
    },
  });
  await expect(
    tools.executeTool("create_workspace", {
      ...base,
      branchName: " review ",
      baseBranch: " main ",
    }),
  ).resolves.toMatchObject({
    content: [],
    structuredContent: {
      serverId,
      workspaceId: "ws-review",
      cwd: "/synthetic/trees/review",
      isolation: "worktree",
    },
  });
  const common = {
    cwd: root,
    projectId,
    title: "Review",
    paseoHome: "/synthetic/home",
    worktreesRoot: "/synthetic/trees",
  };
  expect(worktree.mock.calls).toEqual([
    [{ ...common, action: "checkout", refName: "feature" }],
    [{ ...common, action: "branch-off", branchName: "review", refName: "main" }],
  ]);
  expect(projectLookup.mock.calls).toEqual([]);
});

test("local discovery redacts metadata until inspection and loses a workspace immediately when it leaves the active registry", async () => {
  const { catalog, records } = host();
  const tools = catalog();
  const record = {
    ...checkout("review", root),
    metadata: { notes: "private draft" },
    labels: ["review"],
    title: "Editorial review",
  };
  records.set("review", record);
  records.set("hidden", { ...checkout("hidden", `${root}/hidden`), background: true });
  await expect(
    tools.executeTool("list_workspaces", { projectId: ` ${projectId} `, query: " Editorial " }),
  ).resolves.toEqual({
    content: [],
    structuredContent: {
      serverId,
      workspaces: [
        {
          workspaceId: "review",
          projectId,
          project: "Notes",
          name: "Editorial review",
          cwd: root,
          branch: "main",
          isolation: "local",
          updatedAt: now,
          hasMetadata: true,
        },
      ],
      totalCount: 1,
      hasMore: false,
    },
  });
  await expect(tools.executeTool("inspect_workspace", {})).resolves.toEqual(
    failed("workspaceId is required outside an agent-scoped session"),
  );
  await expect(
    tools.executeTool("inspect_workspace", { workspaceId: " review " }),
  ).resolves.toMatchObject({
    content: [],
    structuredContent: {
      serverId,
      workspaceId: "review",
      projectId,
      project: "Notes",
      title: "Editorial review",
      kind: "local_checkout",
      branch: "main",
      labels: ["review"],
      metadata: { notes: "private draft" },
      background: false,
    },
  });
  records.delete("review");
  await expect(tools.executeTool("inspect_workspace", { workspaceId: "review" })).resolves.toEqual(
    failed("Workspace review not found"),
  );
  await expect(tools.executeTool("list_workspaces", { projectId })).resolves.toEqual({
    content: [],
    structuredContent: { serverId, workspaces: [], totalCount: 0, hasMore: false },
  });
});
