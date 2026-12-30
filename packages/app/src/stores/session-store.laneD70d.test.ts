import { afterEach, describe, expect, it } from "vitest";
import { useSessionStore, type Agent, type AgentFileExplorerState } from "./session-store";

const serverId = "session-lane-server";
const createdAt = new Date("2026-12-28T00:00:00.000Z");

function createAgent(id: string): Agent {
  return {
    serverId,
    id,
    provider: "codex",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt,
    updatedAt: createdAt,
    lastUserMessageAt: null,
    lastActivityAt: createdAt,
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
    workspaceId: "workspace-1",
    model: null,
    parentAgentId: null,
    labels: {},
  };
}

function explorerState(): AgentFileExplorerState {
  return {
    directories: new Map([
      [
        "/repo",
        {
          path: "/repo",
          entries: [
            {
              name: "README.md",
              path: "/repo/README.md",
              kind: "file",
              size: 12,
              modifiedAt: "2026-12-28T00:00:00.000Z",
            },
          ],
        },
      ],
    ]),
    isLoading: false,
    lastError: null,
    pendingRequest: null,
    currentPath: "/repo",
    history: ["/"],
    lastVisitedPath: "/repo",
    selectedEntryPath: "/repo/README.md",
    listingGeneration: 0,
  };
}

afterEach(() => {
  useSessionStore.getState().clearSession(serverId);
});

describe("session store lane D workflows", () => {
  it("commits auxiliary session state together, preserves map identity on no-op updates, and clears it on teardown", () => {
    useSessionStore.getState().initializeSession(serverId, null, 3);
    const store = useSessionStore.getState();
    const explorer = new Map([["agent-1", explorerState()]]);
    const permissions = new Map();

    store.setFileExplorer(serverId, explorer);
    store.setPendingPermissions(serverId, permissions);
    store.setHasHydratedAgents(serverId, true);
    store.setHasHydratedWorkspaces(serverId, true);
    store.setHasWorkspaceDirectorySnapshot(serverId, true);
    store.setFocusedAgentId(serverId, "agent-1");
    store.setFocusedTerminalId(serverId, "terminal-1");

    const session = useSessionStore.getState().getSession(serverId);
    expect(session).toMatchObject({
      serverId,
      clientGeneration: 3,
      hasHydratedAgents: true,
      hasHydratedWorkspaces: true,
      hasWorkspaceDirectorySnapshot: true,
      focusedAgentId: "agent-1",
      focusedTerminalId: "terminal-1",
    });
    expect(session?.fileExplorer).toBe(explorer);
    expect(session?.messageSubmissions).toEqual(new Map());
    expect(session?.pendingPermissions).toBe(permissions);

    const beforeNoOp = useSessionStore.getState();
    store.setFileExplorer(serverId, explorer);
    store.setPendingPermissions(serverId, permissions);
    expect(useSessionStore.getState()).toBe(beforeNoOp);

    store.setAgentLastActivityBatch(
      new Map([
        ["agent-1", new Date("2026-12-28T00:01:00.000Z")],
        ["agent-2", new Date("2026-12-28T00:02:00.000Z")],
      ]),
    );
    expect(useSessionStore.getState().agentLastActivity).toEqual(
      new Map([
        ["agent-1", new Date("2026-12-28T00:01:00.000Z")],
        ["agent-2", new Date("2026-12-28T00:02:00.000Z")],
      ]),
    );

    store.clearSession(serverId);
    expect(useSessionStore.getState().getSession(serverId)).toBeUndefined();
    expect(useSessionStore.getState().agentLastActivity).toEqual(
      new Map([
        ["agent-1", new Date("2026-12-28T00:01:00.000Z")],
        ["agent-2", new Date("2026-12-28T00:02:00.000Z")],
      ]),
    );
  });

  it("coalesces pending activity through a session replacement and removes only owned activity on clear", () => {
    useSessionStore.getState().initializeSession(serverId, null);
    useSessionStore.getState().setAgents(serverId, new Map([["agent-1", createAgent("agent-1")]]));
    useSessionStore
      .getState()
      .setAgentLastActivity("agent-1", new Date("2026-12-28T00:03:00.000Z"));
    useSessionStore
      .getState()
      .setAgentLastActivity("agent-1", new Date("2026-12-28T00:04:00.000Z"));
    useSessionStore.getState().clearSession(serverId);

    expect(useSessionStore.getState().getSession(serverId)).toBeUndefined();
    expect(useSessionStore.getState().agentLastActivity.has("agent-1")).toBe(false);
  });

  it("publishes the active agent directory and removes entries when the active map changes", () => {
    useSessionStore.getState().initializeSession(serverId, null);
    const active = createAgent("active");
    const detail = createAgent("detail");
    useSessionStore.getState().setAgents(serverId, new Map([[active.id, active]]));
    useSessionStore.getState().setAgentDetails(serverId, new Map([[detail.id, detail]]));

    expect(
      useSessionStore
        .getState()
        .getAgentDirectory(serverId)
        ?.map((entry) => entry.id),
    ).toEqual(["active"]);

    useSessionStore.getState().setAgents(serverId, new Map());
    expect(useSessionStore.getState().getAgentDirectory(serverId)).toEqual([]);
  });
});
