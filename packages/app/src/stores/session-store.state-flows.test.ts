import { afterEach, describe, expect, it } from "vitest";

import {
  useSessionStore,
  type Agent,
  type DaemonServerInfo,
  type WorkspaceDescriptor,
} from "./session-store";

const serverId = "state-flow-server";

function initialize(): void {
  useSessionStore.getState().initializeSession(serverId, null);
}

function agent(id: string): Agent {
  return {
    serverId,
    id,
    provider: "codex",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: new Date(0),
    updatedAt: new Date(0),
    lastUserMessageAt: null,
    lastActivityAt: new Date(0),
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: false,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: null,
    cwd: "/repo",
    model: null,
    parentAgentId: null,
    labels: {},
  };
}

function workspace(id: string): WorkspaceDescriptor {
  return {
    id,
    projectId: "project-1",
    projectDisplayName: "Project 1",
    projectCustomName: null,
    projectRootPath: "/repo",
    workspaceDirectory: "/repo",
    projectKind: "git",
    workspaceKind: "local_checkout",
    name: "main",
    status: "done",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    lastUserMessageAt: null,
    statusEnteredAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
  };
}

afterEach(() => {
  useSessionStore.getState().clearSession(serverId);
});

describe("session-store state flows", () => {
  it("normalizes server metadata and preserves state identity for a duplicate update", () => {
    initialize();
    const info: DaemonServerInfo = {
      serverId: "canonical-server",
      hostname: " host.local ",
      version: " v1.2.3 ",
      desktopManaged: true,
    };
    useSessionStore.getState().updateSessionServerInfo(serverId, info);
    const firstState = useSessionStore.getState();
    const firstSession = firstState.sessions[serverId];
    if (!firstSession) throw new Error("Expected a session");

    expect(firstSession.serverInfo).toEqual({
      serverId: "canonical-server",
      hostname: "host.local",
      version: "v1.2.3",
      desktopManaged: true,
    });
    useSessionStore.getState().updateSessionServerInfo(serverId, info);
    expect(useSessionStore.getState()).toBe(firstState);
    expect(useSessionStore.getState().sessions[serverId]).toBe(firstSession);
  });

  it("only allows a restore failure after restoring starts, then clears it when the descriptor arrives", () => {
    initialize();
    const store = useSessionStore.getState();
    store.setWorkspaceRestoreStatus(serverId, "workspace-1", "failed");
    expect(store.getSession(serverId)?.restoringWorkspaces).toEqual(new Map());

    store.setWorkspaceRestoreStatus(serverId, "workspace-1", "restoring");
    store.setWorkspaceRestoreStatus(serverId, "workspace-1", "failed");
    expect(store.getSession(serverId)?.restoringWorkspaces).toEqual(
      new Map([["workspace-1", "failed"]]),
    );

    store.mergeWorkspaces(serverId, [workspace("workspace-1")]);
    expect(store.getSession(serverId)?.restoringWorkspaces).toEqual(new Map());
    store.setWorkspaceRestoreStatus(serverId, "workspace-1", "failed");
    expect(store.getSession(serverId)?.restoringWorkspaces).toEqual(new Map());
  });

  it("advances history generation without losing the previous synchronized generation", () => {
    initialize();
    const store = useSessionStore.getState();
    store.markAgentHistorySynchronized(serverId, "agent-1");
    expect(store.getSession(serverId)?.agentHistorySyncGeneration).toEqual(
      new Map([["agent-1", 0]]),
    );

    store.bumpHistorySyncGeneration(serverId);
    store.markAgentHistorySynchronized(serverId, "agent-1");
    expect(store.getSession(serverId)?.historySyncGeneration).toBe(1);
    expect(store.getSession(serverId)?.agentHistorySyncGeneration).toEqual(
      new Map([["agent-1", 1]]),
    );

    store.setAgentAuthoritativeHistoryApplied(serverId, "agent-1", true);
    store.setAgentAuthoritativeHistoryApplied(serverId, "agent-1", false);
    expect(store.getSession(serverId)?.agentAuthoritativeHistoryApplied).toEqual(new Map());
  });

  it("applies a timeline response as one transition and clears the head on an empty follow-up", () => {
    initialize();
    const store = useSessionStore.getState();
    store.applyAgentTimelineResponseState(serverId, "agent-1", {
      items: [
        {
          kind: "assistant_message",
          id: "row-1",
          text: "ready",
          timestamp: new Date("2026-12-01T00:00:00.000Z"),
        },
      ],
      head: [
        {
          kind: "assistant_message",
          id: "head-1",
          text: "live",
          timestamp: new Date("2026-12-01T00:01:00.000Z"),
        },
      ],
      range: { epoch: "epoch-1", startSeq: 1, endSeq: 2 },
      older: "available",
      newer: true,
      synchronized: false,
      acknowledgedClientMessageIds: [],
    });
    expect(store.getSession(serverId)?.agentStreamHead.get("agent-1")).toHaveLength(1);
    expect(store.getSession(serverId)?.agentTimelineHasNewer.get("agent-1")).toBe(true);

    store.applyAgentTimelineResponseState(serverId, "agent-1", {
      items: [],
      head: [],
      range: null,
      older: "none",
      newer: false,
      synchronized: true,
      acknowledgedClientMessageIds: [],
    });
    const session = store.getSession(serverId);
    if (!session) throw new Error("Expected a session");
    expect(session.agentStreamTail.get("agent-1")).toEqual([]);
    expect(session.agentStreamHead.has("agent-1")).toBe(false);
    expect(session.agentTimelineCursor.has("agent-1")).toBe(false);
    expect(session.agentAuthoritativeHistoryApplied.get("agent-1")).toBe(true);
  });

  it("keeps hydration flags and focus independent when unrelated state changes", () => {
    initialize();
    const store = useSessionStore.getState();
    store.setHasHydratedAgents(serverId, true);
    store.setHasHydratedWorkspaces(serverId, true);
    store.setHasWorkspaceDirectorySnapshot(serverId, true);
    store.setFocusedAgentId(serverId, "agent-1");
    store.setFocusedTerminalId(serverId, "terminal-1");
    store.setIsPlayingAudio(serverId, true);

    const session = store.getSession(serverId);
    if (!session) throw new Error("Expected a session");
    expect({
      agents: session.hasHydratedAgents,
      workspaces: session.hasHydratedWorkspaces,
      directory: session.hasWorkspaceDirectorySnapshot,
      focusedAgent: session.focusedAgentId,
      focusedTerminal: session.focusedTerminalId,
      audio: session.isPlayingAudio,
    }).toEqual({
      agents: true,
      workspaces: true,
      directory: true,
      focusedAgent: "agent-1",
      focusedTerminal: "terminal-1",
      audio: true,
    });

    store.setHasHydratedAgents(serverId, true);
    store.setFocusedAgentId(serverId, "agent-1");
    expect(store.getSession(serverId)).toBe(session);
  });

  it("keeps top-level activity for another agent when a session is cleared", () => {
    initialize();
    const store = useSessionStore.getState();
    store.setAgents(serverId, new Map([["agent-in-session", agent("agent-in-session")]]));
    const current = new Date("2026-12-01T00:00:00.000Z");
    store.setAgentLastActivityBatch(
      new Map([
        ["agent-in-session", current],
        ["agent-outside-session", current],
      ]),
    );
    store.clearSession(serverId);

    expect(useSessionStore.getState().sessions[serverId]).toBeUndefined();
    expect(useSessionStore.getState().agentLastActivity).toEqual(
      new Map([["agent-outside-session", current]]),
    );
  });
});
