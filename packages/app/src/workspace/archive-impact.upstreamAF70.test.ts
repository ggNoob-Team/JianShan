import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TURN_LIVENESS_IDLE } from "@/timeline/turn-liveness";
import { useSessionStore, type Agent, type WorkspaceDescriptor } from "@/stores/session-store";
import { getCurrentProjectRemoveImpact, getCurrentWorkspaceArchiveImpact } from "./archive-impact";

const SERVER_A = "archive-impact-server-a";
const SERVER_B = "archive-impact-server-b";
const NOW = new Date("2026-12-30T00:00:00.000Z");

function workspace(
  id: string,
  projectId: string | null,
  overrides: Partial<WorkspaceDescriptor> = {},
): WorkspaceDescriptor {
  return {
    createdAt: NOW,
    lastUserMessageAt: null,
    id,
    projectId,
    projectDisplayName: projectId,
    projectRootPath: projectId ? `/repo/${projectId}` : null,
    projectKind: projectId ? "git" : null,
    workspaceDirectory: `/repo/${id}`,
    workspaceKind: "worktree",
    name: id,
    status: "done",
    statusEnteredAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
    ...overrides,
  };
}

function agent(id: string, workspaceId: string, overrides: Partial<Agent> = {}): Agent {
  return {
    serverId: SERVER_A,
    id,
    provider: "codex",
    status: "idle",
    createdAt: NOW,
    updatedAt: NOW,
    lastUserMessageAt: null,
    lastActivityAt: NOW,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: false,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: id,
    cwd: `/repo/${workspaceId}`,
    workspaceId,
    model: null,
    thinkingOptionId: null,
    parentAgentId: null,
    labels: {},
    turn: TURN_LIVENESS_IDLE,
    ...overrides,
  };
}

function seedSession(serverId: string, workspaces: WorkspaceDescriptor[], agents: Agent[]): void {
  const store = useSessionStore.getState();
  store.initializeSession(serverId, null);
  store.setWorkspaces(serverId, new Map(workspaces.map((item) => [item.id, item])));
  store.setAgents(serverId, new Map(agents.map((item) => [item.id, item])));
}

beforeEach(() => {
  seedSession(SERVER_A, [], []);
  seedSession(SERVER_B, [], []);
});

afterEach(() => {
  useSessionStore.getState().clearSession(SERVER_A);
  useSessionStore.getState().clearSession(SERVER_B);
});

describe("current workspace archive impact", () => {
  it("counts only live agents in the target workspace and treats closed turns separately from archived agents", () => {
    const target = workspace("ws-target", "project-a", { archivingAt: "2026-12-30T00:00:00.000Z" });
    const other = workspace("ws-other", "project-a");
    seedSession(
      SERVER_A,
      [target, other],
      [
        agent("open-turn", target.id, {
          turn: { phase: "open", turnId: "turn-open", startedAt: NOW, cancellationRequestId: null },
        }),
        agent("closed-agent", target.id, { status: "closed" }),
        agent("lagging-idle", target.id, {
          status: "running",
          turn: { phase: "idle", cancellationRequestId: null, closedTurnId: "turn-old" },
        }),
        agent("archived-agent", target.id, {
          status: "running",
          archivedAt: NOW,
          turn: {
            phase: "open",
            turnId: "turn-archived",
            startedAt: NOW,
            cancellationRequestId: null,
          },
        }),
        agent("other-workspace", other.id, {
          status: "running",
          turn: {
            phase: "open",
            turnId: "turn-other",
            startedAt: NOW,
            cancellationRequestId: null,
          },
        }),
      ],
    );

    expect(
      getCurrentWorkspaceArchiveImpact({ serverId: SERVER_A, workspaceId: target.id }),
    ).toEqual({
      activeAgentCount: 3,
      runningAgentCount: 1,
    });
  });

  it("isolates the same workspace id on different hosts and returns zero for an unknown target", () => {
    seedSession(
      SERVER_A,
      [workspace("shared-id", "project-a")],
      [
        agent("host-a-agent", "shared-id", {
          turn: { phase: "open", turnId: "turn-a", startedAt: NOW, cancellationRequestId: null },
        }),
      ],
    );
    seedSession(
      SERVER_B,
      [workspace("shared-id", "project-b")],
      [
        agent("host-b-agent", "shared-id", {
          turn: { phase: "open", turnId: "turn-b", startedAt: NOW, cancellationRequestId: null },
        }),
      ],
    );

    expect(
      getCurrentWorkspaceArchiveImpact({ serverId: SERVER_A, workspaceId: "shared-id" }),
    ).toEqual({
      activeAgentCount: 1,
      runningAgentCount: 1,
    });
    expect(
      getCurrentWorkspaceArchiveImpact({ serverId: SERVER_A, workspaceId: "missing" }),
    ).toEqual({
      activeAgentCount: 0,
      runningAgentCount: 0,
    });
    expect(
      getCurrentWorkspaceArchiveImpact({ serverId: "missing", workspaceId: "shared-id" }),
    ).toEqual({
      activeAgentCount: 0,
      runningAgentCount: 0,
    });
  });
});

describe("current project removal impact", () => {
  it("counts active workspaces and agents across selected hosts while excluding archiving workspaces and unrelated projects", () => {
    const a1 = workspace("a1", "project-a");
    const a2 = workspace("a2", "project-a");
    const archiving = workspace("a-archiving", "project-a", {
      archivingAt: "2026-12-30T00:00:00.000Z",
    });
    const unrelated = workspace("a-other", "project-other");
    const b1 = workspace("b1", "project-a");
    seedSession(
      SERVER_A,
      [a1, a2, archiving, unrelated],
      [
        agent("a1-running", a1.id, {
          status: "running",
          turn: { phase: "open", turnId: "turn-a1", startedAt: NOW, cancellationRequestId: null },
        }),
        agent("a1-idle", a1.id),
        agent("a2-closed", a2.id, { status: "closed" }),
        agent("archiving-agent", archiving.id, { status: "running" }),
        agent("unrelated-agent", unrelated.id, { status: "running" }),
      ],
    );
    seedSession(
      SERVER_B,
      [b1],
      [
        agent("b1-running", b1.id, {
          status: "running",
          turn: { phase: "pending_next", cancellationRequestId: null },
        }),
      ],
    );

    expect(
      getCurrentProjectRemoveImpact([
        { serverId: SERVER_A, projectId: "project-a" },
        { serverId: SERVER_B, projectId: "project-a" },
        { serverId: SERVER_A, projectId: "project-a" },
      ]),
    ).toEqual({
      workspaceCount: 3,
      activeAgentCount: 4,
      runningAgentCount: 2,
    });
  });

  it("does not leak impact from an empty host or project with no active workspaces", () => {
    seedSession(
      SERVER_A,
      [workspace("archiving-only", "project-a", { archivingAt: "now" })],
      [agent("archived-workspace-agent", "archiving-only", { status: "running" })],
    );

    expect(getCurrentProjectRemoveImpact([{ serverId: SERVER_A, projectId: "project-a" }])).toEqual(
      {
        workspaceCount: 0,
        activeAgentCount: 0,
        runningAgentCount: 0,
      },
    );
    expect(getCurrentProjectRemoveImpact([{ serverId: SERVER_B, projectId: "missing" }])).toEqual({
      workspaceCount: 0,
      activeAgentCount: 0,
      runningAgentCount: 0,
    });
  });
});
