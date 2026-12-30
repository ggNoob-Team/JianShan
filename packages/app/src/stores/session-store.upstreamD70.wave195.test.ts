/** @vitest-environment jsdom */
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPendingProviderSwitchItem, createUserMessage } from "@/types/stream";
import {
  type Agent,
  type DaemonServerInfo,
  type ProjectDescriptor,
  getSessionAgentBase,
  normalizeWorkspaceDescriptor,
  selectAgentLoadingWait,
  selectAgentSentMessages,
  selectAgentTimelineState,
  selectAgentTimelineTurnPresentation,
  selectAgentTurnPresentation,
  useSessionStore,
  useWorkspaceRestoreStatus,
} from "./session-store";

const east = "east-195";
const west = "west-195";
const chat = "chat-195";
const sibling = "sibling-195";
const start = Date.UTC(2026, 11, 30, 8);
const timestamp = new Date(start);
const store = useSessionStore.getState();
const clients: DaemonClient[] = [];

function offlineClient(clientId: string) {
  const client = new DaemonClient({
    clientId,
    url: "ws://offline.invalid/ws",
    reconnect: { enabled: false },
    livenessHeartbeat: false,
    transportFactory: () => {
      throw new Error("Session tests cannot open a transport");
    },
  });
  clients.push(client);
  return client;
}

function session(host = east) {
  const current = store.getSession(host);
  if (!current) throw new Error(`Missing session: ${host}`);
  return current;
}

function agent(id: string, serverId = east): Agent {
  return {
    serverId,
    id,
    workspaceId: `workspace-${id}`,
    provider: "codex",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: new Date(start),
    updatedAt: new Date(start),
    lastActivityAt: new Date(start),
    lastUserMessageAt: null,
    archivedAt: null,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: `Review ${id}`,
    cwd: "/repo",
    model: "base",
    parentAgentId: null,
    labels: { task: "review" },
  };
}

function message(clientMessageId: string) {
  return createUserMessage({ clientMessageId, text: `Review ${clientMessageId}`, timestamp });
}

function workspace(id: string) {
  return normalizeWorkspaceDescriptor({
    id,
    name: id,
    projectId: "repo",
    projectDisplayName: "Repo",
    projectRootPath: "/repo",
    workspaceDirectory: `/repo/${id}`,
    projectKind: "git",
    workspaceKind: "checkout",
    createdAt: timestamp.toISOString(),
    status: "running",
    statusEnteredAt: timestamp.toISOString(),
    activityAt: "invalid",
    archivingAt: null,
    diffStat: null,
    scripts: [
      {
        scriptName: "preview",
        type: "service",
        hostname: "preview.invalid",
        port: 3000,
        proxyUrl: null,
        lifecycle: "running",
        health: "healthy",
        exitCode: null,
        terminalId: null,
      },
    ],
  });
}

beforeEach(() => {
  store.initializeSession(east, offlineClient("east-initial"), 1);
  store.initializeSession(west, offlineClient("west-initial"), 1);
});

afterEach(async () => {
  cleanup();
  store.clearSession(east);
  store.clearSession(west);
  await Promise.all(clients.splice(0).map((client) => client.close()));
});

describe("session directory reconciliation", () => {
  it("rolls back a pending archive to the newest server snapshot without repainting equal projections", () => {
    const original = agent(chat);
    store.setAgents(
      east,
      new Map([
        [chat, original],
        [sibling, agent(sibling)],
      ]),
    );
    store.setAgents(west, new Map([[chat, agent(chat, west)]]));
    const peer = session(west);
    const otherActivity = session().workspaceAgentActivity.get(`workspace-${sibling}`);
    const archiveTime = new Date(start + 1000);
    store.setAgentOverlay(east, chat, (row) => ({ ...row, archivedAt: archiveTime }));
    const archived = session().agents.get(chat);
    expect(archived).toEqual({ ...original, archivedAt: archiveTime });
    expect(getSessionAgentBase(east, chat)).toBe(original);
    expect([...session().workspaceAgentActivity.keys()]).toEqual([`workspace-${sibling}`]);
    const onChange = vi.fn();
    const stop = useSessionStore.subscribe(
      (state) => state.sessions[east]?.agents.get(chat),
      onChange,
    );
    try {
      const pending = session();
      store.setAgents(east, (rows) => {
        expect(rows.get(chat)).toBe(original);
        return rows;
      });
      expect(session()).toBe(pending);
      store.setAgents(east, (rows) => new Map(rows).set(chat, agent(chat)));
      expect(session().agents.get(chat)).toBe(archived);
      expect(onChange).not.toHaveBeenCalled();
      const revised = {
        ...agent(chat),
        title: "Server edit",
        model: "new-model",
        updatedAt: new Date(start + 2000),
      };
      store.setAgents(east, (rows) => new Map(rows).set(chat, revised));
      const projected = session().agents.get(chat);
      expect(projected).toEqual({ ...revised, archivedAt: archiveTime });
      expect(projected?.turn).toBe(original.turn);
      expect(projected?.capabilities).toBe(original.capabilities);
      expect(projected?.labels).toBe(original.labels);
      expect(getSessionAgentBase(east, chat)).toBe(revised);
      expect(onChange).toHaveBeenCalledWith(projected, archived);
      store.setAgentOverlay(east, chat, null);
      expect(session().agents.get(chat)).toEqual(revised);
      expect(session().workspaceAgentActivity.get(`workspace-${chat}`)).toEqual({
        agentId: chat,
        status: "done",
        enteredAt: revised.updatedAt,
        createdByName: null,
        createdByVirtual: false,
      });
      expect(session().workspaceAgentActivity.get(`workspace-${sibling}`)).toBe(otherActivity);
      const restored = session();
      store.setAgentOverlay(east, chat, null);
      expect(session()).toBe(restored);
      expect(onChange).toHaveBeenCalledTimes(2);
      expect(session(west)).toBe(peer);
      expect(getSessionAgentBase(west, chat)).toEqual(agent(chat, west));
    } finally {
      stop();
    }
  });

  it("retires edits on confirmed archive, provider replacement and deletion but retains an edit moving to details", () => {
    const removed = "removed-195";
    const moved = "moved-195";
    const rows = new Map<string, Agent>();
    for (const id of [chat, sibling, removed, moved]) rows.set(id, agent(id));
    store.setAgents(east, rows);
    for (const id of rows.keys())
      store.setAgentOverlay(east, id, (row) => ({ ...row, title: `Draft ${id}` }));
    const details = { ...agent(moved), title: "Latest detail" };
    store.setAgentDetails(east, new Map([[moved, details]]));
    expect(session().agentDetails.get(moved)?.title).toBe(`Draft ${moved}`);
    const archived = { ...agent(chat), archivedAt: new Date(start + 3000) };
    const switched: Agent = { ...agent(sibling), provider: "claude", model: "replacement" };
    store.setAgents(
      east,
      new Map([
        [chat, archived],
        [sibling, switched],
      ]),
    );
    expect(session().agents).toEqual(
      new Map([
        [chat, archived],
        [sibling, switched],
      ]),
    );
    expect([...session().agentOverlays.keys()]).toEqual([moved]);
    expect(session().agentOverlayBases).toEqual(new Map([[moved, details]]));
    expect(getSessionAgentBase(east, removed)).toBeNull();
    store.setAgentDetails(east, (prev) => {
      expect(prev.get(moved)).toBe(details);
      return new Map(prev).set(moved, { ...details, model: "updated" });
    });
    store.setAgentOverlay(east, moved, (row) => ({ ...row, model: "local" }));
    expect(session().agentDetails.get(moved)).toEqual({ ...details, model: "local" });
    store.setAgentOverlay(east, moved, null);
    expect(getSessionAgentBase(east, moved)).toEqual({ ...details, model: "updated" });
    store.setAgents(east, rows);
    expect(session().agents.get(chat)).toBe(rows.get(chat));
    expect(session().agents.get(removed)).toBe(rows.get(removed));
    expect(session().agentOverlays.size).toBe(0);
    expect(session().agentOverlayBases.size).toBe(0);
  });

  it("resolves a restore from an equal descriptor while a different host still requires an upgrade", () => {
    const cached = workspace("work");
    const project: ProjectDescriptor = {
      projectId: "repo",
      projectDisplayName: "Repo",
      projectCustomName: null,
      projectRootPath: "/repo",
      projectKind: "git",
    };
    store.setProjects(east, [project]);
    store.setWorkspaces(east, new Map([[cached.id, cached]]));
    const cache = session();
    store.setWorkspaces(east, (prev) => prev);
    store.mergeWorkspaces(east, [workspace("work")]);
    expect(session()).toBe(cache);
    store.setWorkspaceRestoreStatus(east, "work", "restoring");
    store.setWorkspaceRestoreStatus(west, "work", "needs-host-upgrade");
    const { result, rerender } = renderHook<
      ReturnType<typeof useWorkspaceRestoreStatus>,
      { host: string | null; id: string | null }
    >(({ host, id }) => useWorkspaceRestoreStatus(host, id), {
      initialProps: { host: east, id: "work" },
    });
    expect(result.current).toBe("restoring");
    act(() => {
      store.setWorkspaceRestoreStatus(east, "work", "restoring");
      store.setWorkspaceRestoreStatus(east, "work", "failed");
    });
    expect(result.current).toBe("restoring");
    rerender({ host: west, id: "work" });
    expect(result.current).toBe("needs-host-upgrade");
    act(() => {
      store.mergeWorkspaces(east, [workspace("work"), workspace("other")]);
      store.setWorkspaceRestoreStatus(west, "work", "failed");
    });
    expect(result.current).toBe("needs-host-upgrade");
    expect(session().workspaces.get("work")).toBe(cached);
    expect(session().workspaces.get("other")).toMatchObject({
      createdAt: timestamp,
      activityAt: null,
      scripts: [{ scriptName: "preview", health: "healthy" }],
    });
    rerender({ host: east, id: "work" });
    expect(result.current).toBeNull();
    act(() => {
      store.clearWorkspaceRestoreStatus(west, "work");
      store.removeProject(east, "repo");
    });
    expect(session().projects.has("repo")).toBe(false);
    expect(session().workspaces.get("work")).toBe(cached);
    rerender({ host: west, id: "work" });
    expect(result.current).toBeNull();
    rerender({ host: null, id: null });
    act(() => {
      store.setWorkspaceRestoreStatus(west, "work", "restoring");
    });
    expect(result.current).toBeNull();
    rerender({ host: west, id: "work" });
    expect(result.current).toBe("restoring");
  });
});

describe("host recovery and timeline ownership", () => {
  it("replaces one client and refreshes its permissions without disturbing another host's synced chat", () => {
    const info: DaemonServerInfo = {
      serverId: east,
      hostname: " east ",
      version: " 1.0 ",
      permissions: ["daemon.manage", "access.manage"],
    };
    store.updateSessionServerInfo(east, info);
    for (const host of [east, west]) {
      store.setAgents(host, new Map([[chat, agent(chat, host)]]));
      store.markAgentHistorySynchronized(host, chat);
      store.setAgentStreamState(host, chat, { tail: [message(host)] });
    }
    const peer = session(west);
    const cached = session();
    expect(cached.serverInfo).toEqual({ ...info, hostname: "east", version: "1.0" });
    store.updateSessionServerInfo(east, {
      ...info,
      permissions: ["daemon.manage", "access.manage"],
    });
    store.markAgentHistorySynchronized(east, chat);
    expect(session()).toBe(cached);
    if (!cached.client) throw new Error("Expected an initialized client before reconnect");
    store.updateSessionClient(east, cached.client, 2);
    store.bumpHistorySyncGeneration(east);
    expect(session().client).toBe(cached.client);
    expect(session().clientGeneration).toBe(2);
    expect(session().historySyncGeneration).toBe(1);
    expect(session().agentHistorySyncGeneration.get(chat)).toBe(0);
    const replacement = offlineClient("east-reconnected");
    store.updateSessionClient(east, replacement, 3);
    store.updateSessionServerInfo(east, { ...info, permissions: ["daemon.manage"] });
    expect(session().serverInfo?.permissions).toEqual(["daemon.manage"]);
    store.updateSessionServerInfo(east, { ...info, permissions: ["access.manage"] });
    expect(session().serverInfo?.permissions).toEqual(["access.manage"]);
    expect(session().client).toBe(replacement);
    expect(session().clientGeneration).toBe(3);
    expect(session().agentStreamTail).toBe(cached.agentStreamTail);
    const held = { turnId: null, startedAt: timestamp };
    store.setAgentTimelineUnsettledTurn(east, chat, held);
    const waiting = session();
    store.setAgentTimelineUnsettledTurn(east, chat, { turnId: null, startedAt: new Date(start) });
    expect(session()).toBe(waiting);
    const nextTurn = { turnId: null, startedAt: new Date(start + 1000) };
    store.setAgentTimelineUnsettledTurn(east, chat, nextTurn);
    expect(selectAgentTimelineTurnPresentation(session(), chat)).toEqual({
      ...nextTurn,
      isActive: true,
      isCancelling: false,
    });
    expect(selectAgentTurnPresentation(session(), chat).isActive).toBe(false);
    const recovered = [message(east), message("reconnected")];
    store.applyAgentTimelineResponseState(east, chat, {
      items: recovered,
      head: [],
      range: { epoch: "east-history", startSeq: 1, endSeq: 2 },
      older: "none",
      newer: false,
      synchronized: true,
      acknowledgedClientMessageIds: [],
    });
    expect(session().agentHistorySyncGeneration.get(chat)).toBe(1);
    expect(selectAgentTimelineTurnPresentation(session(), chat)).toEqual({
      turnId: null,
      startedAt: null,
      isActive: false,
      isCancelling: false,
    });
    expect(selectAgentSentMessages(session(), chat)).toEqual([
      "Review reconnected",
      `Review ${east}`,
    ]);
    expect(session(west)).toBe(peer);
    expect(selectAgentSentMessages(peer, chat)).toEqual([`Review ${west}`]);
  });

  it("releases a paged timeline without losing the rewind fence, sibling history or an in-flight send", () => {
    store.setAgents(
      east,
      new Map([
        [chat, agent(chat)],
        [sibling, agent(sibling)],
      ]),
    );
    const history = [message("history")];
    const other = [message("other")];
    const range = { epoch: "before", startSeq: 5, endSeq: 10 };
    store.setAgentStreamTail(
      east,
      new Map([
        [chat, history],
        [sibling, other],
      ]),
    );
    store.setAgentStreamHead(east, (prev) => new Map(prev).set(chat, [message("live")]));
    store.markCachedTimelineRestored(east, chat);
    store.setAgentTimelineCursor(east, (prev) => new Map(prev).set(chat, range));
    store.setAgentTimelineHasOlder(east, (prev) => new Map(prev).set(chat, true));
    store.setAgentTimelineHasNewer(east, (prev) => new Map(prev).set(chat, true));
    store.setAgentTimelineOlderFetchInFlight(east, (prev) => new Map(prev).set(chat, true));
    store.markAgentHistorySynchronized(east, chat);
    store.setAgentAuthoritativeHistoryApplied(east, chat, true);
    expect(selectAgentTimelineState(session(), chat)).toEqual({
      status: "synced",
      items: history,
      range,
      older: "available",
      newer: "available",
    });
    expect(selectAgentLoadingWait(session(), chat)).toEqual({
      waitingFor: "history",
      source: "host",
    });
    store.recordAgentTimelineRewind(east, chat, { epoch: "before", seq: 12 });
    const fenced = session();
    store.recordAgentTimelineRewind(east, chat, { epoch: "before", seq: 9 });
    store.setAgentTimelineHasOlder(east, (prev) => prev);
    store.setAgentTimelineHasNewer(east, (prev) => prev);
    store.setAgentTimelineCursor(east, (prev) => prev);
    store.setAgentTimelineOlderFetchInFlight(east, (prev) => prev);
    store.setAgentAuthoritativeHistoryApplied(east, chat, true);
    expect(session()).toBe(fenced);
    store.recordAgentTimelineRewind(east, chat, { epoch: "after", seq: 1 });
    store.setAgentAuthoritativeHistoryApplied(east, chat, false);
    expect(selectAgentTimelineState(session(), chat)).toEqual({
      status: "painted",
      items: history,
    });
    store.beginAgentMessageSubmission(east, chat, message("outgoing"));
    const pending = session().messageSubmissions.get(chat);
    expect(pending).toEqual([
      { clientMessageId: "outgoing", providerAcknowledged: false, rpcSettled: false },
    ]);
    store.releaseAgentTimeline(east, chat);
    const released = session();
    expect(selectAgentTimelineState(released, chat)).toEqual({ status: "cold" });
    expect(selectAgentLoadingWait(released, chat)).toEqual({
      waitingFor: "history",
      source: "cache",
    });
    expect(released.agentStreamTail.get(sibling)).toBe(other);
    expect(released.agentStreamHead.has(chat)).toBe(false);
    expect(released.agentTimelineCursor.has(chat)).toBe(false);
    expect(released.agentTimelineHasOlder.has(chat)).toBe(false);
    expect(released.agentTimelineHasNewer.has(chat)).toBe(false);
    expect(released.agentTimelineOlderFetchInFlight.has(chat)).toBe(false);
    expect(released.agentHistorySyncGeneration.has(chat)).toBe(false);
    expect(released.agentTimelineLatestRewind.get(chat)).toEqual({ epoch: "after", seq: 1 });
    expect(released.messageSubmissions.get(chat)).toBe(pending);
    store.releaseAgentTimeline(east, chat);
    expect(session()).toBe(released);
    expect(store.rejectAgentMessageSubmission(east, chat, "outgoing")).toBe("rejected");
    expect(session().agentStreamTail.has(chat)).toBe(false);
    expect(selectAgentTurnPresentation(session(), chat).isActive).toBe(false);
  });

  it("ignores replayed delivery batches and evicts only the oldest unrefreshed IDs when a new batch overlaps", () => {
    const ids = Array.from({ length: 256 }, (_, i) => `queued-${i}`);
    const task = { id: "check", text: "Review the queue", completed: false };
    store.setAgentStreamState(west, chat, { deliveredQueueMessageIds: ["queued-1"] });
    store.setAgentStreamState(east, sibling, { deliveredQueueMessageIds: ["queued-2"] });
    for (let i = 0; i < ids.length; i += 100) {
      store.setAgentStreamState(east, chat, {
        deliveredQueueMessageIds: ids.slice(i, i + 100),
        taskSnapshot: [task],
      });
    }
    const full = session();
    expect(Array.from(full.observedDeliveredQueueIds.get(chat) ?? [])).toEqual(ids);
    expect(full.agentTasks.get(chat)).toEqual([task]);
    store.setAgentStreamState(east, chat, {
      deliveredQueueMessageIds: ["queued-2", "queued-1"],
      taskSnapshot: [{ ...task }],
    });
    expect(session()).toBe(full);
    store.setAgentStreamState(east, chat, {
      deliveredQueueMessageIds: ["queued-0", "queued-256", "queued-257"],
      taskSnapshot: [],
    });
    expect(Array.from(session().observedDeliveredQueueIds.get(chat) ?? [])).toEqual([
      ...ids.slice(3),
      "queued-0",
      "queued-256",
      "queued-257",
    ]);
    expect(session().agentTasks.has(chat)).toBe(false);
    store.releaseAgentTimeline(east, chat);
    expect(session().observedDeliveredQueueIds).toEqual(
      new Map([[sibling, new Set(["queued-2"])]]),
    );
    expect(session(west).observedDeliveredQueueIds.get(chat)).toEqual(new Set(["queued-1"]));
  });

  it("joins a creation handoff to a live echo in place and commits it without duplicating history", () => {
    const first = message("initial");
    const second = message("follow-up");
    const echo = createUserMessage({
      ...second,
      text: "server placeholder",
      messageId: "server-2",
      timelineCursor: { epoch: "live", seq: 2, anchorSeq: 2 },
    });
    expect(store.handoffCreatedAgentUserMessage(east, chat, first)).toBe(true);
    store.setAgentStreamHead(
      east,
      new Map([
        [chat, [echo]],
        [sibling, [message("independent")]],
      ]),
    );
    const tail = session().agentStreamTail;
    expect(store.handoffCreatedAgentUserMessage(east, chat, second)).toBe(true);
    const joined = session();
    const merged = { ...echo, text: second.text };
    expect(joined.agentStreamHead.get(chat)).toEqual([merged]);
    expect(joined.agentStreamTail).toBe(tail);
    expect(store.handoffCreatedAgentUserMessage(east, chat, second)).toBe(false);
    store.setAgentStreamHead(east, (prev) => prev);
    store.setAgentStreamTail(east, (prev) => prev);
    expect(session()).toBe(joined);
    store.setAgentStreamState(east, chat, { tail: [first, merged], head: [] });
    expect(selectAgentSentMessages(session(), chat)).toEqual([second.text, first.text]);
    expect(session().agentStreamHead.has(chat)).toBe(false);
    expect(selectAgentSentMessages(session(), sibling)).toEqual(["Review independent"]);
    const committed = session();
    store.clearAgentStreamHead(east, chat);
    expect(session()).toBe(committed);
    store.clearAgentStreamHead(east, sibling);
    expect(selectAgentSentMessages(session(), sibling)).toEqual([]);
  });
});

describe("submission recovery and disconnect cleanup", () => {
  it("rolls back only the failed provider switch and keeps the recovered canonical message on a late RPC failure", () => {
    const remote = createUserMessage({ messageId: "previous", text: "Earlier", timestamp });
    const before = session();
    expect(() => store.beginAgentMessageSubmission(east, chat, remote)).toThrow(
      "Beginning a message submission requires client identity",
    );
    expect(session()).toBe(before);
    store.setAgentStreamState(east, chat, { head: [remote] });
    const first = message("first");
    const switched = message("switch");
    const providerSwitch = createPendingProviderSwitchItem({
      clientMessageId: "switch",
      fromProvider: "codex",
      toProvider: "claude",
      timestamp,
    });
    store.beginAgentMessageSubmission(east, chat, first);
    store.beginAgentMessageSubmission(east, chat, switched, { providerSwitch });
    expect(session().agentStreamHead.get(chat)).toEqual([remote, first, providerSwitch, switched]);
    expect(store.rejectAgentMessageSubmission(east, chat, "switch")).toBe("rejected");
    expect(session().agentStreamHead.get(chat)).toEqual([remote, first]);
    expect(session().messageSubmissions.get(chat)).toEqual([
      { clientMessageId: "first", rpcSettled: false, providerAcknowledged: false },
    ]);
    const canonical = { ...first, messageId: "remote-first" };
    store.applyAgentTimelineResponseState(east, chat, {
      items: [remote, canonical],
      head: [],
      range: { epoch: "new", startSeq: 1, endSeq: 2 },
      older: "none",
      newer: false,
      synchronized: true,
      acknowledgedClientMessageIds: ["first"],
    });
    expect(session().messageSubmissions.get(chat)).toEqual([
      { clientMessageId: "first", rpcSettled: false, providerAcknowledged: true },
    ]);
    expect(selectAgentTurnPresentation(session(), chat).isActive).toBe(false);
    expect(store.rejectAgentMessageSubmission(east, chat, "first")).toBe("accepted");
    expect(session().agentStreamTail.get(chat)).toEqual([remote, canonical]);
    expect(session().messageSubmissions.has(chat)).toBe(false);
    const recovered = session();
    expect(store.rejectAgentMessageSubmission(east, chat, "first")).toBe("unknown");
    expect(session()).toBe(recovered);
  });

  it("settles identical client IDs on two hosts independently in opposite acknowledgement orders", () => {
    const shared = message("shared");
    store.beginAgentMessageSubmission(east, chat, shared);
    store.beginAgentMessageSubmission(west, chat, shared);
    store.acceptAgentMessageSubmission(east, chat, "shared");
    const canonicalWest = { ...shared, messageId: "west-confirmed" };
    store.setAgentStreamState(west, chat, {
      tail: [canonicalWest],
      acknowledgedClientMessageIds: ["shared"],
    });
    expect(selectAgentTurnPresentation(session(), chat).isActive).toBe(true);
    expect(selectAgentTurnPresentation(session(west), chat).isActive).toBe(false);
    const canonicalEast = { ...shared, messageId: "east-confirmed" };
    store.applyAgentTimelineResponseState(east, chat, {
      items: [canonicalEast],
      head: [],
      range: { epoch: "east", startSeq: 1, endSeq: 1 },
      older: "none",
      newer: false,
      synchronized: true,
      acknowledgedClientMessageIds: ["shared"],
    });
    expect(session().messageSubmissions.has(chat)).toBe(false);
    expect(session(west).messageSubmissions.get(chat)).toEqual([
      { clientMessageId: "shared", rpcSettled: false, providerAcknowledged: true },
    ]);
    store.acceptAgentMessageSubmission(west, chat, "shared");
    expect(session(west).messageSubmissions.has(chat)).toBe(false);
    expect(session(west).agentStreamTail.get(chat)).toEqual([canonicalWest]);
    expect(session().agentStreamTail.get(chat)).toEqual([canonicalEast]);
  });

  it("does not let queued activity override a fresher directory refresh and flushes the other host on removal", () => {
    const detail = "detail-195";
    store.setAgents(east, new Map([[chat, agent(chat)]]));
    store.setAgentDetails(east, new Map([[detail, agent(detail)]]));
    store.setAgents(west, new Map([[sibling, agent(sibling, west)]]));
    const peer = session(west);
    const newer = new Date(start + 5000);
    store.setAgentLastActivity(chat, new Date(start + 3000));
    store.setAgentLastActivityBatch((prev) => new Map(prev).set(chat, newer));
    const refreshed = useSessionStore.getState();
    store.flushAgentLastActivity();
    store.setAgentLastActivityBatch((prev) => new Map(prev).set(chat, new Date(newer.getTime())));
    expect(useSessionStore.getState()).toBe(refreshed);
    expect(store.getAgentDirectory(east)).toMatchObject([{ id: chat, lastActivityAt: newer }]);
    store.setAgentLastActivity(detail, newer);
    store.setAgentLastActivity(sibling, newer);
    store.clearSession(east);
    expect(store.getAgentDirectory(east)).toBeUndefined();
    const activity = useSessionStore.getState().agentLastActivity;
    expect(activity.has(chat)).toBe(false);
    expect(activity.has(detail)).toBe(false);
    expect(activity.get(sibling)).toBe(newer);
    expect(session(west)).toBe(peer);
    expect(store.getAgentDirectory(west)).toMatchObject([{ id: sibling, lastActivityAt: newer }]);
  });

  it("ignores late directory, pagination and UI completions after removal and starts a new generation cold", () => {
    const old = session();
    if (!old.client) throw new Error("Expected the original client before removal");
    store.setAgents(east, new Map([[chat, agent(chat)]]));
    store.setFocusedTerminalId(east, "terminal");
    store.setIsPlayingAudio(east, true);
    store.setWorkspaceRestoreStatus(east, "work", "restoring");
    store.setAgentStreamState(west, chat, { tail: [message("west")] });
    const peer = session(west);
    store.clearSession(east);
    const afterRemoval = useSessionStore.getState();
    const changed = vi.fn();
    const stop = useSessionStore.subscribe(changed);
    const staleUpdate = vi.fn(() => {
      throw new Error("Stale updater ran on a missing session");
    });
    try {
      store.updateSessionClient(east, old.client, old.clientGeneration);
      store.updateSessionServerInfo(east, { serverId: east, hostname: "removed", version: "1" });
      store.bumpHistorySyncGeneration(east);
      store.setAgents(east, staleUpdate);
      store.setAgentDetails(east, staleUpdate);
      store.setWorkspaces(east, staleUpdate);
      store.mergeWorkspaces(east, [workspace("work")]);
      store.setWorkspaceRestoreStatus(east, "work", "failed");
      store.setInitializingAgents(east, staleUpdate);
      store.setAgentStreamTail(east, staleUpdate);
      store.setAgentStreamHead(east, staleUpdate);
      store.setAgentStreamState(east, chat, { tail: [message("late")] });
      expect(store.handoffCreatedAgentUserMessage(east, chat, message("late"))).toBe(false);
      store.clearAgentStreamHead(east, chat);
      store.setAgentTimelineCursor(east, staleUpdate);
      store.setAgentTimelineHasOlder(east, staleUpdate);
      store.setAgentTimelineHasNewer(east, staleUpdate);
      store.setAgentTimelineOlderFetchInFlight(east, staleUpdate);
      store.setAgentAuthoritativeHistoryApplied(east, chat, true);
      store.markAgentHistorySynchronized(east, chat);
      store.setFocusedTerminalId(east, null);
      store.setIsPlayingAudio(east, false);
      store.setPendingPermissions(east, staleUpdate);
      store.setFileExplorer(east, staleUpdate);
      expect(staleUpdate).not.toHaveBeenCalled();
      expect(changed).not.toHaveBeenCalled();
      expect(useSessionStore.getState()).toBe(afterRemoval);
      expect(getSessionAgentBase(east, chat)).toBeNull();
    } finally {
      stop();
    }
    const clean = offlineClient("east-new");
    store.initializeSession(east, clean, 2);
    expect(session().client).toBe(clean);
    expect(session().clientGeneration).toBe(2);
    expect(session().serverInfo).toBeNull();
    expect(session().restoringWorkspaces.size).toBe(0);
    expect(session().workspaces.size).toBe(0);
    expect(selectAgentTimelineState(session(), chat)).toEqual({ status: "cold" });
    expect(selectAgentLoadingWait(session(), chat)).toEqual({
      waitingFor: "agent",
      source: "cache",
    });
    expect(session(west)).toBe(peer);
    expect(selectAgentSentMessages(session(west), chat)).toEqual(["Review west"]);
  });
});
