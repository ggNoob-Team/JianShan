import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { getOpenAgentTabLabel, parentAddressLabels } from "@getpaseo/protocol/agent-labels";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { FileAgentActorLedger } from "./agent-actor-ledger.js";
import {
  ensureAgentLoaded,
  ensureUnarchivedAgentLoaded,
  loadAgentHistory,
} from "./agent-loading.js";
import {
  AgentManager,
  type AgentArchivedCallback,
  type CreateAgentOptions,
  type ManagedAgent,
} from "./agent-manager.js";
import {
  RewindAppliedError,
  RewindNotAppliedError,
  type AgentSessionConfig,
  type AgentTimelineItem,
  type AgentStreamEvent,
  type ImportableProviderSession,
} from "./agent-sdk-types.js";
import { StaleProviderSessionError } from "./stale-provider-session-error.js";
import { renderProviderPromptText } from "./provider-switch/handoff-context.js";
import { prepareAgentMessage } from "./agent-messages/index.js";
import { AgentStorage } from "./agent-storage.js";

const logger = createTestLogger();
const workspaceId = "workspace-b70";
const stamp = "2026-12-03T04:05:06.000Z";
const actor = { clientId: "desktop-1", clientName: "Offline reviewer" };
let cwd: string;
let manager: AgentManager;
let storage: AgentStorage;
let ledger: FileAgentActorLedger;

function providers() {
  return {
    codex: createTestAgentClient("codex"),
    claude: createTestAgentClient("claude"),
    opencode: createTestAgentClient("opencode"),
  };
}
let clients: ReturnType<typeof providers>;

beforeEach(async () => {
  cwd = await createTempDir("manager-b70-", { cleanup: "manual" });
  // The shared fake stores provider replay rows under os.tmpdir(), independently of AgentStorage.
  for (const key of ["TMPDIR", "TEMP", "TMP", "HOME", "USERPROFILE", "CODEX_HOME"])
    vi.stubEnv(key, cwd);
  clients = providers();
  storage = new AgentStorage(path.join(cwd, "agents"), logger);
  ledger = new FileAgentActorLedger(path.join(cwd, "actors"));
  manager = new AgentManager({ clients, registry: storage, actorLedger: ledger, logger });
});

afterEach(async () => {
  try {
    manager.setQueuedFollowUpHook(null);
    for (const agent of manager.listAgents({ includeInternal: true })) {
      if (manager.hasInFlightRun(agent.id)) await manager.cancelAgentRun(agent.id);
      await manager.closeAgent(agent.id);
    }
    await manager.flushForShutdown();
    await storage.flush();
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await removeTempDir(cwd);
  }
});

function create(
  config: Partial<AgentSessionConfig> = {},
  options: Partial<CreateAgentOptions> = {},
) {
  return manager.createAgent({ provider: "codex", cwd, ...config }, undefined, {
    workspaceId,
    ...options,
  });
}
function loader() {
  return { agentManager: manager, agentStorage: storage, logger };
}
function session(agent: ManagedAgent) {
  if (!agent.session) throw new Error(`Expected live session for ${agent.id}`);
  return agent.session;
}
function cleanupCandidate(id: string) {
  const candidate = manager.getRuntimeCleanupCandidates().find((item) => item.agentId === id);
  if (!candidate) throw new Error(`Missing cleanup candidate for ${id}`);
  return candidate;
}
function gate() {
  let release: () => void = () => {
    throw new Error("Uninitialized gate");
  };
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

const report: AgentTimelineItem = {
  type: "plugin",
  id: "check-1",
  pluginId: "review",
  kind: "checks",
  version: 1,
  data: { passed: 4 },
};

test("archiving a fleet closes nested helpers but detaches open tabs and cross-workspace children even after a detach observer fails", async () => {
  const parent = await create();
  const labels = { ...parentAddressLabels({ agentId: parent.id, serverId: "here" }), team: "docs" };
  const nested = await create({}, { labels });
  const grandchild = await create(
    {},
    { labels: parentAddressLabels({ agentId: nested.id, serverId: "here" }) },
  );
  const tab = await create(
    {},
    {
      labels: {
        ...labels,
        [getOpenAgentTabLabel("mobile")]: "true",
        [getOpenAgentTabLabel("desktop")]: "false",
      },
    },
  );
  const other = await create({}, { workspaceId: "separate", labels });
  await manager.closeAgent(other.id);
  await manager.closeAgent(grandchild.id);
  const detached = vi
    .fn<(id: string) => Promise<void>>()
    .mockRejectedValueOnce(new Error("detachment listener failed"))
    .mockResolvedValue(undefined);
  manager.setAgentDetachedCallback(detached);
  const archived = await manager.archiveAgent(parent.id, stamp);
  expect(archived).toEqual({ archivedAt: stamp });
  for (const id of [parent.id, nested.id, grandchild.id]) {
    expect(manager.getAgent(id)).toBeNull();
    await expect(storage.get(id)).resolves.toMatchObject({
      archivedAt: stamp,
      lastStatus: "closed",
    });
  }
  expect(manager.listAgents().map((entry) => entry.id)).toEqual([tab.id]);
  expect(manager.getAgent(tab.id)?.labels).toEqual({ team: "docs" });
  expect((await storage.get(other.id))?.labels).toEqual({ team: "docs" });
  expect((await storage.listActive()).map((record) => record.id).sort()).toEqual(
    [tab.id, other.id].sort(),
  );
  expect(detached.mock.calls.flat().sort()).toEqual([tab.id, other.id].sort());
  await expect(manager.detachAgent(tab.id)).resolves.toMatchObject({
    live: true,
    previousParentAgentId: null,
  });
  await expect(manager.detachAgent(other.id)).resolves.toMatchObject({
    live: false,
    previousParentAgentId: null,
  });
  expect(detached).toHaveBeenCalledTimes(2);
});

test("retains the last private helper response only in memory, including after a duplicate archive, then expires it", async () => {
  const parent = await create();
  const helper = await create(
    { internal: true },
    { labels: parentAddressLabels({ agentId: parent.id, serverId: "here" }) },
  );
  await manager.runAgent(helper.id, "respond with exactly: privately reviewed");
  expect(manager.listAgents().map((entry) => entry.id)).toEqual([parent.id]);
  expect(cleanupCandidate(helper.id).isEligible()).toBe(false);
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(stamp) });
  await manager.archiveAgent(parent.id, stamp);
  expect(manager.getAgent(helper.id)).toBeNull();
  await expect(storage.get(helper.id)).resolves.toBeNull();
  expect(manager.listRetiredInternalAgents()).toMatchObject([
    {
      record: { id: helper.id, internal: true, archivedAt: stamp },
      lastMessage: "privately reviewed",
    },
  ]);
  await expect(manager.archiveAgent(helper.id)).resolves.toEqual({ archivedAt: stamp });
  vi.setSystemTime(Date.parse(stamp) + 599_999);
  expect(manager.getRetiredInternalAgent(helper.id)?.lastMessage).toBe("privately reviewed");
  vi.setSystemTime(Date.parse(stamp) + 600_000);
  expect(manager.getRetiredInternalAgent(helper.id)).toBeNull();
  expect(manager.listRetiredInternalAgents()).toEqual([]);
});

test("consecutive client archives share the queue purge and preserve sender evidence and outstanding IDs for startup repair", async () => {
  const { id } = await create({}, { initialTitle: "Queue owner" });
  const entered = gate();
  const finish = gate();
  const release = vi.fn<() => void>();
  const guard = vi.fn(() => release);
  manager.setAwaitedAgents({
    awaitedCount: () => 0,
    onAwaitedChange: () => () => {},
    beginAgentArchive: guard,
  });
  const archived = vi.fn<AgentArchivedCallback>();
  manager.setAgentArchivedCallback(archived);
  const purge = vi.fn(
    async (
      _agentId: string,
      _options?: { actorAgentId?: string; recipientTitle?: string | null },
    ) => {
      entered.release();
      await finish.promise;
      return ["q2", "q3"];
    },
  );
  manager.setArchivedQueueBoundary({
    pendingIds: () => ["q1", "q2"],
    pendingSources: () => [
      { kind: "agent-message", agentId: "sender" },
      { kind: "agent-notification", agentId: "watcher", event: "finished" },
    ],
    async clearArchived(agentId, options) {
      return { cleared: false, unclearedIds: await purge(agentId, options) };
    },
  });
  const original = manager.archiveAgentForClient(id, { actorAgentId: "supervisor" });
  await entered.promise;
  const duplicate = manager.archiveAgentForClient(id);
  const during = await storage.get(id);
  finish.release();
  const [first, second] = await Promise.all([original, duplicate]);
  expect(during?.archivedQueueIds).toEqual(["q1", "q2"]);
  expect(first).toEqual(second);
  expect(guard).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledTimes(1);
  expect(purge.mock.calls).toEqual([
    [id, { actorAgentId: "supervisor", recipientTitle: "Queue owner" }],
  ]);
  expect(archived).toHaveBeenCalledTimes(1);
  const context = archived.mock.calls[0]?.[1];
  expect(context).toMatchObject({
    wasActive: true,
    title: "Queue owner",
    actorAgentId: "supervisor",
  });
  expect(context?.hasQueuedMessageFrom?.("sender")).toBe(true);
  expect(context?.hasQueuedMessageFrom?.("watcher")).toBe(false);
  expect((await storage.get(id))?.archivedQueueIds).toEqual(["q1", "q2", "q3"]);
  await manager.removeArchivedQueueIds(id, ["q1", "q3"]);
  expect((await storage.get(id))?.archivedQueueIds).toEqual(["q2"]);
  await manager.removeArchivedQueueIds(id, ["q2"]);
  expect((await storage.get(id))?.archivedQueueIds).toBeUndefined();
});

test("retains a closed writer's history and metadata through native archive failure and a rejected then retried restore", async () => {
  const nativeArchive = vi
    .fn<NonNullable<typeof clients.codex.archiveNativeSession>>()
    .mockRejectedValueOnce(new Error("archive unavailable"));
  const restore = vi
    .fn<NonNullable<typeof clients.codex.unarchiveNativeSession>>()
    .mockRejectedValueOnce(new Error("restore blocked"))
    .mockResolvedValue(undefined);
  clients.codex.archiveNativeSession = nativeArchive;
  clients.codex.unarchiveNativeSession = restore;
  const { id, persistence } = await create(
    { model: "gpt-5.4" },
    { labels: { phase: "old", remove: "obsolete" } },
  );
  if (!persistence) throw new Error("Missing fake persistence handle");
  await manager.closeAgent(id);
  const committed = await manager.appendTimelineItem(id, report);
  expect(committed).toMatchObject({ seq: 1, retirementCount: 0 });
  await expect(manager.getTimeline(id)).resolves.toEqual([report]);
  await expect(
    manager.appendTimelineItem(id, { type: "assistant_message", text: "not from a provider" }),
  ).rejects.toThrow(`Unknown agent '${id}'`);
  await manager.archiveSnapshot(id, stamp);
  expect(nativeArchive).toHaveBeenCalledWith(persistence);
  await expect(ensureUnarchivedAgentLoaded(id, loader())).rejects.toThrow(
    `Agent is archived: ${id}`,
  );
  await expect(manager.appendTimelineItem(id, report)).rejects.toThrow(`Unknown agent '${id}'`);
  await expect(loadAgentHistory(id, loader())).resolves.toMatchObject({
    kind: "stored",
    record: { archivedAt: stamp },
  });
  await ensureAgentLoaded(id, { ...loader(), purpose: "history" });
  await expect(manager.unarchiveSnapshot(id)).rejects.toThrow("restore blocked");
  expect(manager.getAgent(id)).toBeNull();
  expect((await storage.get(id))?.archivedAt).toBe(stamp);
  await expect(
    manager.unarchiveSnapshot(id, {
      workspaceId: "restored",
      labels: { remove: null, phase: "new" },
    }),
  ).resolves.toBe(true);
  await expect(manager.unarchiveSnapshot(id)).resolves.toBe(false);
  expect(restore).toHaveBeenCalledTimes(2);
  const live = await ensureUnarchivedAgentLoaded(id, loader());
  expect(live).toMatchObject({
    id,
    lifecycle: "idle",
    labels: { phase: "new" },
    workspaceId: "restored",
  });
  expect(live.persistence?.sessionId).toBe(persistence.sessionId);
  expect(await manager.getTimeline(id)).toEqual([report]);
  await manager.archiveAgent(id, stamp);
  await manager.unarchiveSnapshotByHandle(persistence);
  expect((await storage.get(id))?.archivedAt).toBeNull();
  expect(restore).toHaveBeenCalledTimes(3);
});

test("a failed permission submission can be retried but concurrent answers are excluded until the provider settles", async () => {
  const agent = await create({ modeId: "always-ask" });
  const live = session(agent);
  const respond = vi.spyOn(live, "respondToPermission");
  const running = manager.runAgent(agent.id, 'printf "ok" > permission.txt');
  await vi.waitFor(() => {
    expect(manager.getPendingPermissions(agent.id)).toHaveLength(1);
  });
  const state = await manager.waitForAgentEvent(agent.id);
  const request = state.permission;
  if (!request) throw new Error("Provider did not publish the write request");
  expect(state.status).toBe("running");
  expect(request).toMatchObject({
    provider: "codex",
    name: "shell",
    kind: "tool",
    input: { command: 'printf "ok" > permission.txt' },
  });
  await expect(manager.markAgentUnread(agent.id)).rejects.toThrow(
    `Agent is no longer settled and read: ${agent.id}`,
  );
  const gateError = new Error("provider did not acknowledge");
  respond.mockRejectedValueOnce(gateError);
  const failure = manager.respondToPermission(agent.id, request.id, { behavior: "allow" });
  const duplicate = manager.respondToPermission(agent.id, request.id, {
    behavior: "deny",
    message: "duplicate",
  });
  await Promise.all([
    expect(failure).rejects.toBe(gateError),
    expect(duplicate).rejects.toThrow(
      "A response to this permission request is already being submitted",
    ),
  ]);
  expect(manager.getPendingPermissions(agent.id)).toEqual([request]);
  expect(existsSync(path.join(cwd, "permission.txt"))).toBe(false);
  await manager.respondToPermission(agent.id, request.id, { behavior: "allow" });
  await running;
  expect(respond).toHaveBeenCalledTimes(2);
  expect(manager.getPendingPermissions(agent.id)).toEqual([]);
  expect(manager.getAgent(agent.id)?.lifecycle).toBe("idle");
  expect(await readFile(path.join(cwd, "permission.txt"), "utf8")).toBe("ok");
});

test("a live provider child blocks idle cleanup until closure cancels it; reopening keeps that child's archived history", async () => {
  const { id } = await create();
  await manager.runAgent(id, "Emit a provider child");
  await manager.flush();
  const child = {
    id: "fixture-child",
    provider: "codex",
    parentAgentId: id,
    title: "Fixture child",
  };
  expect(await manager.listProviderSubagentActivity()).toMatchObject([
    { ...child, status: "running" },
  ]);
  expect(cleanupCandidate(id).isEligible()).toBe(false);
  await expect(manager.archiveProviderSubagents(id)).resolves.toEqual({
    archived: [],
    skippedIds: [child.id],
  });
  await manager.closeAgent(id);
  expect(await manager.listProviderSubagentActivity()).toEqual([]);
  await ensureAgentLoaded(id, loader());
  expect(await manager.getProviderSubagent(id, child.id)).toMatchObject({
    ...child,
    status: "canceled",
  });
  const result = await manager.archiveProviderSubagents(id, {
    archivedAt: stamp,
    subagentIds: [child.id],
  });
  expect(result).toEqual({
    archived: [{ subagentId: child.id, archivedAt: stamp }],
    skippedIds: [],
  });
  await expect(manager.listProviderSubagents(id)).resolves.toEqual([]);
  await expect(manager.listProviderSubagents(id, { includeArchived: true })).resolves.toMatchObject(
    [{ ...child, status: "canceled", archivedAt: stamp }],
  );
});

test("cleanup revalidates the captured activity and retains ownership across close failure; metadata and unread state survive collection", async () => {
  const agent = await create(
    {},
    { labels: { owner: "qa" }, metadata: { stale: true }, createdBy: actor },
  );
  const { id } = agent;
  const outdated = cleanupCandidate(id);
  expect(outdated.isEligible()).toBe(true);
  await manager.updateAgentMetadata(id, {
    title: "  Triage  ",
    labels: { phase: "initial" },
    createdBy: actor,
  });
  expect(outdated.isEligible()).toBe(false);
  await expect(outdated.closeIfEligible(() => true)).resolves.toBe(false);
  await manager.setMetadata(id, { stale: null, ticket: 19 });
  await manager.markAgentUnread(id);
  expect(manager.getAgent(id)?.attention).toMatchObject({
    requiresAttention: true,
    attentionReason: "finished",
  });
  await manager.clearAgentAttention(id);
  await manager.waitForAgentClose(id);
  const candidate = cleanupCandidate(id);
  expect(candidate.identity).toBe(outdated.identity);
  await expect(candidate.closeIfEligible(() => false)).resolves.toBe(false);
  const close = vi
    .spyOn(session(agent), "close")
    .mockRejectedValueOnce(new Error("writer still held"));
  await expect(candidate.closeIfEligible(() => true)).rejects.toThrow("writer still held");
  expect(manager.getAgent(id)?.session).toBe(agent.session);
  await expect(candidate.closeIfEligible(() => true)).resolves.toBe(true);
  expect(close).toHaveBeenCalledTimes(2);
  expect(manager.getAgent(id)).toBeNull();
  expect(manager.getRuntimeCleanupCandidates()).toEqual([]);
  await manager.markAgentUnread(id);
  await expect(manager.markAgentUnread(id)).rejects.toThrow(
    `Agent is no longer settled and read: ${id}`,
  );
  expect(await storage.get(id)).toMatchObject({
    lastStatus: "closed",
    requiresAttention: true,
    attentionReason: "finished",
    title: "Triage",
    createdBy: actor,
    metadata: { ticket: 19 },
  });
  await manager.clearAgentAttention(id);
  await manager.updateAgentMetadata(id, { title: "Ready", labels: { phase: "final" } });
  expect(await manager.setMetadata(id, { ticket: null, result: "done" })).toEqual({
    result: "done",
  });
  const restored = await ensureAgentLoaded(id, loader());
  expect(restored).toMatchObject({
    attention: { requiresAttention: false },
    labels: { owner: "qa", phase: "final" },
    metadata: { result: "done" },
    createdBy: actor,
  });
  expect(cleanupCandidate(id).identity).not.toBe(candidate.identity);
  expect((await storage.get(id))?.title).toBe("Ready");
});

test("failed first-turn admission after switching can be retried from a closed target without duplicating its context marker", async () => {
  const { id, persistence } = await create(
    { provider: "claude", model: "haiku" },
    { labels: { topic: "docs" }, metadata: { ticket: 8 } },
  );
  await manager.runAgent(id, "respond with exactly: retained note", {
    clientMessageId: "origin-1",
  });
  const options = {
    toProvider: "codex",
    model: "gpt-5.4",
    prompt: "continue here",
    messageId: "switch-1",
  };
  const entered = gate();
  const finish = gate();
  const admission = new Error("first turn refused");
  const transition = manager.switchAgentProvider(id, {
    ...options,
    async admitFirstTurn() {
      entered.release();
      await finish.promise;
      throw admission;
    },
  });
  const failure = expect(transition).rejects.toBe(admission);
  await entered.promise;
  try {
    expect(manager.hasInFlightRun(id)).toBe(true);
    const abort = new AbortController();
    const waiting = manager.waitForProviderSwitchUnlessAborted(id, abort.signal);
    abort.abort(new Error("viewer closed"));
    await expect(waiting).rejects.toMatchObject({ name: "AbortError", message: "viewer closed" });
    await expect(manager.setAgentModel(id, "other")).rejects.toThrow(
      "without specifying expectedProvider",
    );
  } finally {
    finish.release();
  }
  await failure;
  expect(manager.hasInFlightRun(id)).toBe(false);
  const target = manager.getAgent(id);
  expect(target?.provider).toBe("codex");
  expect((await storage.get(id))?.previousSessions).toEqual([persistence]);
  const before = (await manager.getTimelineRows(id)).filter(
    (row) => row.item.type === "provider_switch",
  );
  expect(before).toMatchObject([
    {
      item: {
        fromProvider: "claude",
        toProvider: "codex",
        fromSessionId: persistence?.sessionId,
        toSessionId: target?.persistence?.sessionId,
      },
    },
  ]);
  await manager.closeAgent(id);
  const resume = vi.spyOn(clients.codex, "resumeSession");
  const retry = await manager.switchAgentProvider(id, { ...options, prompt: "retry my request" });
  expect(retry.agent).toMatchObject({
    provider: "codex",
    workspaceId,
    labels: { topic: "docs" },
    metadata: { ticket: 8 },
  });
  expect(resume).toHaveBeenCalledTimes(1);
  expect(retry.markerSeq).toBe(before[0]?.seq);
  const text = renderProviderPromptText(retry.handoffPrompt);
  expect(text).toContain("retained note");
  expect(text).toContain("retry my request");
  await manager.runAgent(id, retry.handoffPrompt, { clientMessageId: options.messageId });
  const rows = await manager.getTimelineRows(id);
  expect(rows.filter((row) => row.item.type === "provider_switch")).toEqual(before);
  expect(rows.findLast((row) => row.item.type === "user_message")?.item).toMatchObject({
    text: "retry my request",
    clientMessageId: "switch-1",
  });
  await expect(manager.switchAgentProvider(id, options)).rejects.toThrow(
    "already using provider 'codex'",
  );
});

test("failed target creation leaves the source writable, and switching a dormant agent reuses its owned history", async () => {
  const source = await create();
  const { id } = source;
  const options = { toProvider: "claude", prompt: "use prior work", messageId: "to-claude" };
  const createTarget = vi
    .spyOn(clients.claude, "createSession")
    .mockRejectedValueOnce(new Error("target offline"));
  await expect(manager.switchAgentProvider(id, options)).rejects.toThrow("target offline");
  expect(manager.getAgent(id)?.session).toBe(source.session);
  expect(manager.hasInFlightRun(id)).toBe(false);
  await manager.runAgent(id, "respond with exactly: source intact", {
    clientMessageId: "source-1",
  });
  await manager.closeAgent(id);
  const resumeSource = vi.spyOn(clients.codex, "resumeSession");
  const result = await manager.switchAgentProvider(id, options);
  expect(result.agent.provider).toBe("claude");
  expect(renderProviderPromptText(result.handoffPrompt)).toContain("source intact");
  expect(createTarget).toHaveBeenCalledTimes(2);
  expect(resumeSource).not.toHaveBeenCalled();
  await expect(manager.setAgentMode(id, "auto", { expectedProvider: "codex" })).rejects.toThrow(
    `Cannot update settings for provider 'codex' because agent ${id} is now using 'claude'`,
  );
  await manager.archiveAgent(id, stamp);
  await expect(
    manager.switchAgentProvider(id, { ...options, toProvider: "codex" }),
  ).rejects.toThrow(`Agent is archived: ${id}`);
});

test("retries a stale mode write once, accepts the provider's normalized model and stores only accepted option patches", async () => {
  const { id } = await create({ model: "gpt-5.4-mini", modeId: "auto" });
  const original = manager.getAgent(id);
  if (!original) throw new Error("No live agent");
  const stale = session(original);
  vi.spyOn(stale, "setMode").mockRejectedValueOnce(new StaleProviderSessionError(id));
  const resume = vi.spyOn(clients.codex, "resumeSession");
  expect(() => manager.assertModeAvailable(id, "invalid")).toThrow('Invalid mode "invalid"');
  await expect(manager.setAgentMode(id, "always-ask")).resolves.toBeNull();
  const fresh = manager.getAgent(id);
  if (!fresh) throw new Error("No replacement session");
  expect(fresh.session).not.toBe(stale);
  expect(fresh.currentModeId).toBe("always-ask");
  expect(resume).toHaveBeenCalledTimes(1);
  const current = session(fresh);
  current.setModel = async () => ({ model: "gpt-5.4" });
  await manager.setAgentModel(id, "latest");
  expect(manager.getAgent(id)?.config.model).toBe("gpt-5.4");
  await manager.setAgentModel(id, "  ");
  expect(manager.getAgent(id)?.config.model).toBeUndefined();
  await manager.setAgentThinkingOption(id, "high");
  expect(manager.getAgent(id)?.config.thinkingOptionId).toBe("high");
  const apply = vi
    .fn<NonNullable<typeof current.applyOptions>>()
    .mockRejectedValueOnce(new Error("invalid patch"))
    .mockResolvedValueOnce({ feature: "selected" });
  current.applyOptions = apply;
  await expect(manager.setAgentOptions(id, { feature: "no" })).rejects.toThrow("invalid patch");
  expect(manager.getAgent(id)?.config.providerOptions?.feature).toBeUndefined();
  await manager.setAgentOptions(id, { feature: "requested", stale: null });
  expect(apply.mock.calls).toEqual([[{ feature: "no" }], [{ feature: "requested", stale: null }]]);
  expect(manager.getAgent(id)?.config.providerOptions).toEqual({ feature: "selected" });
  await manager.closeAgent(id);
  await manager.rewriteClosedAgentConfig({
    agentId: id,
    config: { systemPrompt: "Restored instructions" },
  });
  const reopened = await ensureAgentLoaded(id, loader());
  expect(reopened.config).toMatchObject({
    modeId: "always-ask",
    thinkingOptionId: "high",
    systemPrompt: "Restored instructions",
    providerOptions: { feature: "selected" },
  });
  await manager.rewriteClosedAgentConfig({ agentId: id, config: { systemPrompt: "ignored" } });
  expect((await storage.get(id))?.config?.systemPrompt).toBe("Restored instructions");
});

test("steering keeps the active turn, records its native acknowledgement, and uses that id when reverting only files", async () => {
  const entered = gate();
  const finish = gate();
  const steer = vi
    .fn<NonNullable<ReturnType<typeof session>["steerActiveTurn"]>>()
    .mockResolvedValueOnce({ status: "unavailable" })
    .mockResolvedValueOnce({ status: "accepted", providerMessageId: "native-steer" });
  manager.registerClient(
    "codex",
    createTestAgentClient("codex", {
      steerActiveTurn: steer,
      async beforeTurnComplete() {
        entered.release();
        await finish.promise;
      },
    }),
  );
  const agent = await create();
  const { id } = agent;
  await expect(manager.steerOrReplaceActiveTurn(id, "not active")).resolves.toEqual({
    status: "inactive",
  });
  const run = manager.runAgent(id, "respond with exactly: held", { clientMessageId: "primary" });
  await entered.promise;
  try {
    await manager.waitForAgentRunStart(id);
    const turn = manager.getAgent(id)?.activeForegroundTurnId;
    if (!turn) throw new Error("No active turn to steer");
    expect(manager.getMetricsSnapshot()).toMatchObject({
      total: 1,
      byLifecycle: { running: 1 },
      withActiveForegroundTurn: 1,
    });
    const abort = new AbortController();
    const waiting = manager.waitForAgentEvent(id, { signal: abort.signal });
    await vi.waitFor(() => {
      expect(manager.subscriptionCount()).toBe(1);
    });
    abort.abort("stop waiting");
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    expect(manager.subscriptionCount()).toBe(0);
    await expect(
      manager.steerOrReplaceActiveTurn(id, "unsafe fallback", { allowReplace: false }),
    ).resolves.toEqual({ status: "busy" });
    await expect(
      manager.steerAgentRun(id, "focus on tests", { clientMessageId: "steer-one", actor }),
    ).resolves.toEqual({ status: "accepted", providerMessageId: "native-steer" });
    expect(steer.mock.calls.map(([, options]) => options.expectedTurnId)).toEqual([turn, turn]);
    expect(manager.hasPendingTurnWork(id)).toBe(true);
  } finally {
    finish.release();
    await run;
  }
  const rows = await manager.getTimelineRows(id);
  expect(
    rows.filter((row) => row.item.type === "user_message").map((row) => row.item),
  ).toMatchObject([
    { text: "respond with exactly: held", clientMessageId: "primary" },
    { text: "focus on tests", clientMessageId: "steer-one", actor },
  ]);
  const live = session(agent);
  live.capabilities.supportsRewindFiles = true;
  const revertFiles = vi.fn<NonNullable<typeof live.revertFiles>>().mockResolvedValue(undefined);
  live.revertFiles = revertFiles;
  await manager.rewind(id, "steer-one", "files");
  expect(revertFiles.mock.calls).toEqual([[{ messageId: "native-steer" }]]);
  expect(await manager.getTimelineRows(id)).toEqual(rows);
  expect(manager.hasInFlightRun(id)).toBe(false);
});

async function seedConversation() {
  const agent = await create();
  const first: AgentTimelineItem = { type: "user_message", messageId: "native-a", text: "first" };
  const second: AgentTimelineItem = { type: "user_message", messageId: "native-b", text: "second" };
  await manager.appendTimelineItem(agent.id, first);
  await manager.appendTimelineItem(agent.id, { type: "assistant_message", text: "one" });
  await manager.appendTimelineItem(agent.id, second);
  await manager.appendTimelineItem(agent.id, { type: "assistant_message", text: "two" });
  const live = session(agent);
  live.capabilities.supportsRewindConversation = true;
  return { id: agent.id, live, first, second };
}

test("a refused rewind leaves history intact but a committed cut survives a subsequent provider failure", async () => {
  const { id, live, first } = await seedConversation();
  const before = await manager.getTimelineRows(id);
  const original = new Error("provider refresh failed");
  const revert = vi
    .fn<NonNullable<typeof live.revertConversation>>()
    .mockRejectedValueOnce(new RewindNotAppliedError("branch locked"))
    .mockRejectedValueOnce(RewindAppliedError.from({ kind: "at_target" }, original));
  live.revertConversation = revert;
  const retirements: number[] = [];
  const off = manager.subscribe(
    (event) => {
      if (event.type === "timeline_retirement") retirements.push(event.retireFromSeq);
    },
    { agentId: id, replayState: false },
  );
  await expect(manager.rewind(id, "native-b", "conversation")).rejects.toThrow("branch locked");
  expect(await manager.getTimelineRows(id)).toEqual(before);
  expect(retirements).toEqual([]);
  expect(manager.hasInFlightRun(id)).toBe(false);
  await expect(manager.rewind(id, "native-b", "conversation")).rejects.toBe(original);
  expect(revert.mock.calls).toEqual([[{ messageId: "native-b" }], [{ messageId: "native-b" }]]);
  expect(retirements).toEqual([before[2]?.seq]);
  expect(await manager.getTimeline(id)).toEqual([
    first,
    { type: "assistant_message", text: "one" },
  ]);
  expect(await manager.getLoadedTimelineHead(id)).toMatchObject({ retirementCount: 1 });
  await manager.appendTimelineItem(id, report);
  expect((await manager.getTimeline(id)).at(-1)).toEqual(report);
  off();
});

test("resumed provider history settles an unreported rewind without replaying the destructive operation", async () => {
  const { id, live, first } = await seedConversation();
  const revert = vi
    .fn<NonNullable<typeof live.revertConversation>>()
    .mockResolvedValue({ kind: "unreported" });
  live.revertConversation = revert;
  const history: AgentStreamEvent[] = [{ type: "timeline", provider: "codex", item: first }];
  const replacement = createTestAgentClient("codex", { historyEvents: history });
  const resume = vi.spyOn(replacement, "resumeSession");
  manager.registerClient("codex", replacement);
  await manager.rewind(id, "native-b", "conversation");
  expect(revert).toHaveBeenCalledTimes(1);
  expect(resume).toHaveBeenCalledTimes(1);
  expect(manager.getAgent(id)?.session).not.toBe(live);
  expect(await manager.getTimeline(id)).toEqual([
    first,
    { type: "assistant_message", text: "one" },
  ]);
  expect(manager.hasInFlightRun(id)).toBe(false);
});

test("a queue claim prevents collection but is not a phantom run; canceling the claim releases waiters without interrupting the provider", async () => {
  const agent = await create();
  const { id } = agent;
  let ready = true;
  const finalized = vi.fn<(agentId: string) => void>();
  const stopped = vi.fn<(agentId: string) => void>();
  const off = manager.onStop(stopped);
  const interrupt = vi.spyOn(session(agent), "interrupt");
  manager.setQueuedFollowUpHook({
    hasReadyFollowUp: () => ready,
    onForegroundTurnFinalized: finalized,
  });
  await manager.runAgent(id, "respond with exactly: queued");
  expect(finalized.mock.calls).toEqual([[id]]);
  expect(manager.getAgent(id)).toMatchObject({
    lifecycle: "idle",
    pendingTurnClaim: "queued_follow_up",
  });
  expect(manager.hasInFlightRun(id)).toBe(false);
  expect(cleanupCandidate(id).isEligible()).toBe(false);
  manager.releasePendingTurnClaim(id);
  expect(manager.getAgent(id)?.pendingTurnClaim).toBe("queued_follow_up");
  const controller = new AbortController();
  const waiting = manager.waitForAgentRunStart(id, { signal: controller.signal });
  controller.abort(new Error("client left"));
  await expect(waiting).rejects.toMatchObject({ name: "AbortError", message: "client left" });
  expect(manager.subscriptionCount()).toBe(0);
  await expect(manager.cancelAgentRun(id)).resolves.toEqual({ status: "settled" });
  expect(stopped.mock.calls).toEqual([[id]]);
  expect(interrupt).not.toHaveBeenCalled();
  expect(manager.getAgent(id)?.pendingTurnClaim).toBeNull();
  off();
  await manager.runAgent(id, "respond with exactly: next");
  expect(manager.getAgent(id)?.pendingTurnClaim).toBe("queued_follow_up");
  ready = false;
  manager.releasePendingTurnClaim(id);
  expect(manager.getAgent(id)?.pendingTurnClaim).toBeNull();
  await expect(manager.waitForAgentRunStart(id)).rejects.toThrow(`Agent ${id} has no pending run`);
});

test("out-of-band commands respect queue admission and persist errors without allocating or reviving an archived turn", async () => {
  const agent = await create();
  const { id } = agent;
  const live = session(agent);
  const started = vi.spyOn(live, "startTurn");
  const runs: string[] = [];
  live.tryHandleOutOfBand = (prompt) => {
    if (prompt !== "/inspect") return null;
    return {
      async run({ emit }) {
        runs.push(prompt);
        emit({
          type: "timeline",
          provider: "codex",
          item: { type: "notification", level: "info", message: "checking" },
        });
        throw new Error("context missing");
      },
    };
  };
  const message = prepareAgentMessage(
    "/inspect",
    { kind: "agent-message", agentId: "sender" },
    "command-1",
  );
  expect(
    await manager.tryRunOutOfBand(
      id,
      message.prompt,
      { clientMessageId: "command-1" },
      () => false,
    ),
  ).toBe(false);
  expect(await manager.getTimeline(id)).toEqual([]);
  expect(runs).toEqual([]);
  expect(
    await manager.tryRunOutOfBand(id, message.prompt, { clientMessageId: "command-1" }, () => true),
  ).toBe(true);
  await vi.waitFor(async () => {
    expect(await manager.getLastAssistantMessage(id)).toBe("[Error] context missing");
  });
  expect(runs).toEqual(["/inspect"]);
  expect((await manager.getTimeline(id)).slice(-2)).toEqual([
    { type: "notification", level: "info", message: "checking" },
    { type: "assistant_message", text: "[Error] context missing" },
  ]);
  expect(started).not.toHaveBeenCalled();
  expect(manager.hasInFlightRun(id)).toBe(false);
  await manager.archiveAgent(id, stamp);
  const resume = vi.spyOn(clients.codex, "resumeSession");
  expect(await manager.tryRunOutOfBand(id, message.prompt)).toBe(false);
  expect(resume).not.toHaveBeenCalled();
});

test("import search isolates a failed catalog, orders matches across providers and refreshes the recovered provider only", async () => {
  function item(key: string, seconds: number, preview: string): ImportableProviderSession {
    return {
      providerHandleId: key,
      cwd,
      title: null,
      firstPromptPreview: preview,
      lastPromptPreview: null,
      lastActivityAt: new Date(seconds * 1000),
    };
  }
  const older = item("first", 1, "Review changes");
  const recent = item("second", 2, "REVIEW next steps");
  const newest = item("third", 3, "review release");
  for (const client of Object.values(clients)) client.capabilities.supportsSessionListing = true;
  const one = vi
    .fn<NonNullable<typeof clients.codex.listImportableSessions>>()
    .mockResolvedValue([older, item("ignore", 5, "internal")]);
  const failed = vi
    .fn<NonNullable<typeof clients.claude.listImportableSessions>>()
    .mockRejectedValueOnce(new Error("index offline"))
    .mockResolvedValue([newest]);
  clients.codex.listImportableSessions = one;
  clients.claude.listImportableSessions = failed;
  clients.opencode.listImportableSessions = async () => [recent];
  const found = await manager.listImportableSessions({
    query: " review ",
    limit: 2,
    scanLimit: 15,
    cwd,
  });
  expect(found).toEqual({
    sessions: [
      { ...recent, provider: "opencode" },
      { ...older, provider: "codex" },
    ],
    providerErrors: [{ provider: "claude", message: "index offline" }],
  });
  expect(failed.mock.calls[0]?.[0]?.signal?.aborted).toBe(true);
  expect(one.mock.calls[0]?.[0]).toMatchObject({ query: " review ", limit: 2, scanLimit: 15, cwd });
  await expect(
    manager.listImportableSessions({ providerFilter: new Set(["claude"]) }),
  ).resolves.toEqual({ sessions: [{ ...newest, provider: "claude" }], providerErrors: [] });
  expect(one).toHaveBeenCalledTimes(1);
});

test("draft controls coalesce per configuration, clean up their transient session and recover from a rejected open", async () => {
  const draft = {
    provider: "opencode",
    cwd,
    model: "test-model-alt",
    providerOptions: { test_feature: true },
  };
  const close = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error("already closed"));
  const allowOpen = gate();
  const client = createTestAgentClient("opencode", {
    closeSession: close,
    beforeCreateSession: () => allowOpen.promise,
  });
  const opening = vi
    .spyOn(client, "createSession")
    .mockRejectedValueOnce(new Error("draft unavailable"));
  manager.registerClient("opencode", client);
  await expect(manager.listDraftControls(draft)).rejects.toThrow("draft unavailable");
  // Each caller validates cwd asynchronously. Hold the provider open until both
  // requests have passed that check, so they overlap even on a slow filesystem.
  const resolveOptions = vi.fn<NonNullable<typeof client.effectiveOptions>>((own) => own ?? {});
  client.effectiveOptions = resolveOptions;
  const controls = Promise.all([
    manager.listDraftControls(draft),
    manager.listDraftControls({ ...draft }),
  ]);
  try {
    await vi.waitFor(() => {
      expect(resolveOptions).toHaveBeenCalledTimes(2);
      expect(opening).toHaveBeenCalledTimes(2);
    });
  } finally {
    allowOpen.release();
  }
  const [a, b] = await controls;
  expect(a).toBe(b);
  expect(a).toMatchObject({
    controls: [{ type: "toggle", key: "test_feature", label: "Test feature" }],
    options: { test_feature: true },
  });
  expect(opening).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledTimes(1);
  expect(manager.listAgents({ includeInternal: true })).toEqual([]);
  expect(await manager.listDraftControls({ provider: "opencode", cwd })).toEqual({
    controls: [],
    options: {},
  });
  expect(opening).toHaveBeenCalledTimes(2);
});
