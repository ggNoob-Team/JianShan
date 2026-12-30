import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AggregatedAgent } from "@/hooks/use-aggregated-agents";
import {
  deriveDateGroup,
  deriveProjectDisplayName,
  deriveProjectKey,
  deriveRemoteProjectKey,
  groupAgents,
} from "./agent-grouping";

function agent(input: Partial<AggregatedAgent> = {}): AggregatedAgent {
  return {
    id: input.id ?? "agent",
    serverId: input.serverId ?? "host",
    serverLabel: input.serverLabel ?? "Host",
    title: input.title ?? null,
    status: input.status ?? "idle",
    turn: input.turn ?? { phase: "idle", cancellationRequestId: null },
    lastActivityAt: input.lastActivityAt ?? new Date("2026-12-28T10:00:00.000Z"),
    cwd: input.cwd ?? "/repo/project",
    provider: input.provider ?? "codex",
    workspaceId: input.workspaceId,
    requiresAttention: input.requiresAttention ?? false,
    attentionReason: input.attentionReason ?? null,
    attentionTimestamp: input.attentionTimestamp ?? null,
    archivedAt: input.archivedAt,
    createdAt: input.createdAt ?? new Date("2026-12-28T09:00:00.000Z"),
    labels: input.labels ?? {},
    projectPlacement: input.projectPlacement ?? null,
    pendingPermissionCount: input.pendingPermissionCount ?? 0,
  };
}

describe("agent grouping normalization", () => {
  it("normalizes worktree paths to their parent repository", () => {
    expect(deriveProjectKey("/repo/.paseo/worktrees/feature/packages/app")).toBe("/repo");
    expect(deriveProjectKey("/repo/packages/app")).toBe("/repo/packages/app");
  });

  it("rejects incomplete remotes and normalizes ssh URL variants", () => {
    expect(deriveRemoteProjectKey("  ")).toBeNull();
    expect(deriveRemoteProjectKey("https://github.com/owner/repo.git/")).toBe(
      "remote:github.com/owner/repo",
    );
    expect(deriveRemoteProjectKey("ssh://git@gitlab.example/group/repo.git")).toBe(
      "remote:gitlab.example/group/repo",
    );
    expect(deriveRemoteProjectKey("git@github.com:repo-only.git")).toBeNull();
  });

  it("derives display names from remote and local project keys", () => {
    expect(
      deriveProjectDisplayName({
        projectKey: "remote:github.com/acme/paseo",
        projectName: "fallback",
      }),
    ).toBe("acme/paseo");
    expect(
      deriveProjectDisplayName({
        projectKey: "remote:gitlab.example/group/paseo",
        projectName: "fallback",
      }),
    ).toBe("group/paseo");
    expect(deriveProjectDisplayName({ projectKey: "/repo/paseo", projectName: "Paseo" })).toBe(
      "Paseo",
    );
  });
});

describe("groupAgents active and inactive recovery", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-28T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps attention and pending-permission agents active even with old activity", () => {
    const old = new Date("2020-01-01T00:00:00.000Z");
    const grouped = groupAgents([
      agent({ id: "attention", lastActivityAt: old, requiresAttention: true }),
      agent({ id: "permission", lastActivityAt: old, pendingPermissionCount: 1 }),
      agent({ id: "archived", lastActivityAt: old, archivedAt: old }),
    ]);

    expect(grouped.activeGroups.flatMap((group) => group.agents).map((entry) => entry.id)).toEqual([
      "attention",
      "permission",
    ]);
    expect(
      grouped.inactiveGroups.flatMap((group) => group.agents).map((entry) => entry.id),
    ).toEqual(["archived"]);
  });

  it("limits recently active agents per project but preserves every truly active agent", () => {
    const recent = Array.from({ length: 6 }, (_, index) =>
      agent({
        id: `recent-${index}`,
        lastActivityAt: new Date(`2026-12-28T0${index}:00:00.000Z`),
      }),
    );
    const trulyActive = agent({
      id: "working",
      lastActivityAt: new Date("2026-12-27T23:00:00.000Z"),
      turn: { phase: "open", turnId: "turn", startedAt: null, cancellationRequestId: null },
    });

    const group = groupAgents([...recent, trulyActive]).activeGroups[0];

    expect(group?.activeCount).toBe(1);
    expect(group?.totalCount).toBe(7);
    expect(group?.agents.map((entry) => entry.id)).toEqual([
      "recent-5",
      "recent-4",
      "recent-3",
      "recent-2",
      "recent-1",
      "working",
    ]);
  });

  it("uses deterministic date buckets and newest-first order for inactive agents", () => {
    const grouped = groupAgents([
      agent({ id: "older", lastActivityAt: new Date("2020-01-01T00:00:00.000Z") }),
    ]);
    const dateGroup = grouped.inactiveGroups[0];
    expect(dateGroup?.label).toBe("Older");
    expect(dateGroup?.agents.map((entry) => entry.id)).toEqual(["older"]);
    expect(deriveDateGroup(new Date("2020-01-01T00:00:00.000Z"))).toBe("Older");
  });
});
