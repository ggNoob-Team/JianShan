import { afterEach, describe, expect, it } from "vitest";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { useSessionStore, type Agent } from "./session-store";
import type { StreamItem, UserMessageItem } from "@/types/stream";

const serverId = "session-store-lane-i";
const agentId = "agent-lane-i";
const now = new Date("2026-12-28T00:00:00.000Z");

function agent(): Agent {
  return {
    serverId,
    id: agentId,
    provider: "codex",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: now,
    updatedAt: now,
    lastUserMessageAt: null,
    lastActivityAt: now,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: "Lane agent",
    cwd: "/repo",
    workspaceId: "workspace-lane-i",
    model: null,
    parentAgentId: null,
    labels: {},
  };
}

function submitted(clientMessageId: string): UserMessageItem {
  return {
    kind: "user_message",
    id: clientMessageId,
    clientMessageId,
    text: `message ${clientMessageId}`,
    timestamp: now,
  };
}

afterEach(() => {
  useSessionStore.getState().clearSession(serverId);
});

describe("session store lane D70i transitions", () => {
  it("keeps a client handoff and server metadata atomic across reconnect generations", () => {
    const firstClient = new DaemonClient({
      url: "ws://session-store-first.offline/ws",
      clientId: "session-store-first",
      reconnect: { enabled: false },
    });
    const secondClient = new DaemonClient({
      url: "ws://session-store-second.offline/ws",
      clientId: "session-store-second",
      reconnect: { enabled: false },
    });
    useSessionStore.getState().initializeSession(serverId, firstClient, 1);
    const initialSession = useSessionStore.getState().getSession(serverId);
    if (!initialSession) throw new Error("Expected initialized session");

    useSessionStore.getState().updateSessionClient(serverId, firstClient, 1);
    expect(useSessionStore.getState().getSession(serverId)).toBe(initialSession);
    useSessionStore.getState().updateSessionClient(serverId, secondClient, 2);
    expect(useSessionStore.getState().getSession(serverId)).toMatchObject({
      client: secondClient,
      clientGeneration: 2,
    });

    useSessionStore.getState().updateSessionServerInfo(serverId, {
      serverId: "daemon-lane-i",
      hostname: "  lane-host  ",
      version: " 9.9.9 ",
      features: { directorySync: true },
    });
    expect(useSessionStore.getState().getSession(serverId)?.serverInfo).toEqual({
      serverId: "daemon-lane-i",
      hostname: "lane-host",
      version: "9.9.9",
      features: { directorySync: true },
    });
  });

  it("reconciles optimistic submissions through accept, canonical acknowledgement, and rejection", () => {
    useSessionStore.getState().initializeSession(serverId, null);
    useSessionStore.getState().setAgents(serverId, new Map([[agentId, agent()]]));
    const first = submitted("client-1");
    const second = submitted("client-2");
    const store = useSessionStore.getState();

    store.beginAgentMessageSubmission(serverId, agentId, first);
    store.beginAgentMessageSubmission(serverId, agentId, second);
    expect(store.getSession(serverId)?.messageSubmissions.get(agentId)).toHaveLength(2);
    expect(store.getSession(serverId)?.agentStreamTail.get(agentId)).toEqual([first, second]);

    store.acceptAgentMessageSubmission(serverId, agentId, "client-1");
    store.setAgentStreamState(serverId, agentId, {
      acknowledgedClientMessageIds: ["client-1"],
    });
    const rejection = store.rejectAgentMessageSubmission(serverId, agentId, "client-2");
    expect(rejection).toBe("rejected");
    expect(store.getSession(serverId)?.messageSubmissions.get(agentId)).toBeUndefined();
    expect(store.getSession(serverId)?.agentStreamHead.get(agentId)).toBeUndefined();
  });

  it("applies timeline state while preserving older/newer flags and derives turn presentation", () => {
    useSessionStore.getState().initializeSession(serverId, null);
    useSessionStore.getState().setAgents(serverId, new Map([[agentId, agent()]]));
    const tail: StreamItem[] = [
      { kind: "assistant_message", id: "assistant-1", text: "answer", timestamp: now },
    ];
    const head: StreamItem[] = [
      { kind: "thought", id: "thought-1", text: "thinking", status: "loading", timestamp: now },
    ];
    useSessionStore.getState().applyAgentTimelineResponseState(serverId, agentId, {
      items: tail,
      head,
      range: { epoch: "epoch-i", startSeq: 4, endSeq: 9 },
      older: "available",
      newer: true,
      synchronized: true,
      acknowledgedClientMessageIds: [],
    });

    const session = useSessionStore.getState().getSession(serverId);
    expect(session?.agentStreamTail.get(agentId)).toBe(tail);
    expect(session?.agentStreamHead.get(agentId)).toBe(head);
    expect(session?.agentTimelineHasOlder.get(agentId)).toBe(true);
    expect(session?.agentTimelineHasNewer.get(agentId)).toBe(true);
    expect(session?.agentAuthoritativeHistoryApplied.get(agentId)).toBe(true);
    expect(session?.agentTimelineCursor.get(agentId)).toEqual({
      epoch: "epoch-i",
      startSeq: 4,
      endSeq: 9,
    });
  });

  it("updates queued messages, permissions, hydration, and focused surfaces through functional transitions", () => {
    useSessionStore.getState().initializeSession(serverId, null);
    const store = useSessionStore.getState();
    store.beginAgentMessageSubmission(serverId, agentId, submitted("queued-1"));
    store.beginAgentMessageSubmission(serverId, agentId, submitted("queued-2"));
    store.setPendingPermissions(
      serverId,
      new Map([
        [
          "permission-1",
          {
            key: "permission-1",
            agentId,
            request: { id: "permission-1", provider: "codex", name: "shell", kind: "tool" },
          },
        ],
      ]),
    );
    store.setFocusedAgentId(serverId, agentId);
    store.setFocusedTerminalId(serverId, "terminal-1");
    store.setHasHydratedAgents(serverId, true);
    store.setHasHydratedWorkspaces(serverId, true);
    store.setHasWorkspaceDirectorySnapshot(serverId, true);

    expect(store.getSession(serverId)).toMatchObject({
      focusedAgentId: agentId,
      focusedTerminalId: "terminal-1",
      hasHydratedAgents: true,
      hasHydratedWorkspaces: true,
      hasWorkspaceDirectorySnapshot: true,
    });
    expect(
      store
        .getSession(serverId)
        ?.messageSubmissions.get(agentId)
        ?.map((item) => item.clientMessageId),
    ).toEqual(["queued-1", "queued-2"]);
    expect(store.getSession(serverId)?.pendingPermissions.has("permission-1")).toBe(true);
  });
});
