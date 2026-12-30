import { describe, expect, it } from "vitest";
import {
  deriveWorkspaceAgentVisibility,
  createWorkspaceAgentVisibilitySelector,
  workspaceAgentVisibilityEqual,
  shouldPruneWorkspaceAgentTab,
  buildWorkspaceTabSnapshot,
} from "./agent-visibility";
import { buildWorkspaceTabPersistenceKey } from "./model";
import { revealWorkspaceTab } from "./navigation";
import type { Agent } from "@/stores/session-store";

function agent(id: string, workspaceId: string, patch: Partial<Agent> = {}): Agent {
  const createdAt = new Date("2026-01-01T00:00:00.000Z");
  return {
    serverId: "server-1",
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
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    runtimeInfo: { provider: "codex", sessionId: null },
    title: null,
    cwd: "/repo/worktree",
    workspaceId,
    model: null,
    thinkingOptionId: null,
    parentAgentId: null,
    labels: {},
    requiresAttention: false,
    attentionReason: null,
    attentionTimestamp: null,
    archivedAt: null,
    ...patch,
  };
}

describe("workspace tab core deep coverage", () => {
  it("normalizes persistence keys and rejects missing identity", () => {
    expect(
      buildWorkspaceTabPersistenceKey({ serverId: " server ", workspaceId: " workspace " }),
    ).toBe("server:workspace");
    expect(buildWorkspaceTabPersistenceKey({ serverId: " ", workspaceId: "workspace" })).toBeNull();
    expect(buildWorkspaceTabPersistenceKey({ serverId: "server", workspaceId: " " })).toBeNull();
  });

  it("derives active and auto-open agents while excluding archived, foreign, and generator agents", () => {
    const root = agent("root", "workspace-1");
    const child = agent("child", "workspace-1", { parentAgentId: "root" });
    const generator = agent("generator", "workspace-1", {
      labels: { "paseo.archify.generator": "true" },
    });
    const archived = agent("archived", "workspace-1", {
      archivedAt: new Date("2026-01-02T00:00:00.000Z"),
    });
    const foreign = agent("foreign", "workspace-2");
    const agents = new Map(
      [root, child, generator, archived, foreign].map((item) => [item.id, item]),
    );

    expect(
      deriveWorkspaceAgentVisibility({ sessionAgents: agents, workspaceId: " workspace-1 " }),
    ).toEqual({
      activeAgentIds: new Set(["root", "child", "generator"]),
      autoOpenAgentIds: new Set(["root"]),
      foreignAgentIds: new Set(["foreign"]),
    });
  });

  it("uses agent details to identify a parent and returns empty visibility without a workspace", () => {
    const child = agent("child", "workspace-1", { parentAgentId: "parent" });
    const parent = agent("parent", "workspace-1");
    expect(
      deriveWorkspaceAgentVisibility({
        sessionAgents: new Map([[child.id, child]]),
        agentDetails: new Map([[parent.id, parent]]),
        workspaceId: "workspace-1",
      }).autoOpenAgentIds,
    ).toEqual(new Set());
    expect(deriveWorkspaceAgentVisibility({ sessionAgents: undefined, workspaceId: null })).toEqual(
      {
        activeAgentIds: new Set(),
        autoOpenAgentIds: new Set(),
        foreignAgentIds: new Set(),
      },
    );
  });

  it("memoizes unchanged maps and keeps the previous object for equal recomputations", () => {
    const root = agent("root", "workspace-1");
    const agents = new Map([[root.id, root]]);
    const select = createWorkspaceAgentVisibilitySelector({
      serverId: "server-1",
      workspaceId: "workspace-1",
    });
    const state = { sessions: { "server-1": { agents, agentDetails: new Map() } } };
    const first = select(state);
    expect(select(state)).toBe(first);
    const equivalentMaps = new Map([[root.id, { ...root }]]);
    const second = select({
      sessions: { "server-1": { agents: equivalentMaps, agentDetails: new Map() } },
    });
    expect(second).toBe(first);
    expect(workspaceAgentVisibilityEqual(first, second)).toBe(true);
  });

  it("builds a tab snapshot without changing iterable identities", () => {
    const active = new Set(["agent-1"]);
    const autoOpen = new Set(["agent-1"]);
    const known = ["terminal-1"];
    const standalone = new Set(["terminal-2"]);
    const snapshot = buildWorkspaceTabSnapshot({
      agentVisibility: {
        activeAgentIds: active,
        autoOpenAgentIds: autoOpen,
        foreignAgentIds: new Set(),
      },
      agentsHydrated: true,
      terminalsHydrated: false,
      knownTerminalIds: known,
      standaloneTerminalIds: standalone,
      hasActivePendingTerminalCreate: true,
      hasActivePendingDraftCreate: false,
    });
    expect(snapshot).toEqual({
      agentsHydrated: true,
      terminalsHydrated: false,
      activeAgentIds: active,
      autoOpenAgentIds: autoOpen,
      foreignAgentIds: new Set(),
      knownTerminalIds: known,
      standaloneTerminalIds: standalone,
      hasActivePendingTerminalCreate: true,
      hasActivePendingDraftCreate: false,
    });
  });

  const pruneCases: Array<[Parameters<typeof shouldPruneWorkspaceAgentTab>[0], boolean]> = [
    [{ agentId: "", agentsHydrated: true, activeAgentIds: new Set<string>() }, false],
    [{ agentId: "agent-1", agentsHydrated: false, activeAgentIds: new Set<string>() }, false],
    [{ agentId: "agent-1", agentsHydrated: true, activeAgentIds: new Set(["agent-1"]) }, false],
    [{ agentId: "agent-1", agentsHydrated: true, activeAgentIds: new Set<string>() }, true],
  ];

  it.each(pruneCases)("prune decision %j is %s", (input, expected) => {
    expect(shouldPruneWorkspaceAgentTab(input)).toBe(expected);
  });

  it("returns false for equal sets and true for a changed member", () => {
    expect(
      workspaceAgentVisibilityEqual(
        { activeAgentIds: new Set(["a"]), autoOpenAgentIds: new Set(), foreignAgentIds: new Set() },
        { activeAgentIds: new Set(["a"]), autoOpenAgentIds: new Set(), foreignAgentIds: new Set() },
      ),
    ).toBe(true);
    expect(
      workspaceAgentVisibilityEqual(
        { activeAgentIds: new Set(["a"]), autoOpenAgentIds: new Set(), foreignAgentIds: new Set() },
        { activeAgentIds: new Set(["b"]), autoOpenAgentIds: new Set(), foreignAgentIds: new Set() },
      ),
    ).toBe(false);
  });

  it("reveals a tab only when its destination exists", () => {
    expect(revealWorkspaceTab("missing", "tab-1")).toBeNull();
    expect(revealWorkspaceTab("missing", null)).toBeNull();
  });
});
