import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { AgentActor } from "@getpaseo/protocol/agent-actor";
import type { AdminSnapshot } from "./admin-data.js";
import {
  appendOwnershipAudit,
  buildTeamInsights,
  buildTitleMap,
  deleteRole,
  discoverRoles,
  loadAdminSnapshot,
  loadOwnershipAudit,
  loadRoles,
  reorderRoles,
  upsertRole,
} from "./admin-data.js";

const directories: string[] = [];

const emptySnapshot: AdminSnapshot = {
  agents: [],
  actors: [],
  usages: [],
  roles: [],
  deletedRoleNames: [],
  ownershipAudit: [],
  projects: [],
  workspaces: [],
};

const range = {
  start: "2026-11-02T00:00:00.000Z",
  end: "2026-11-02T00:10:00.000Z",
};

function actor(clientId: string, clientName?: string): AgentActor {
  return clientName ? { clientId, clientName } : { clientId };
}

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(directories.splice(0).map((directory) => removeTempDir(directory)));
});

describe("admin data management views", () => {
  test("returns a deterministic empty management view and recovers from an invalid time zone", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-02T12:34:56.000Z"));

    const team = buildTeamInsights({
      snapshot: emptySnapshot,
      ...range,
      timeZone: "Not/A-Real-Timezone",
    });

    expect(team.generatedAt).toBe("2026-11-02T12:34:56.000Z");
    expect(team.members).toEqual([]);
    expect(team.unassigned).toMatchObject({
      id: "unassigned",
      name: "未分配",
      seconds: 0,
      sessions: 0,
      questionCount: 0,
      acceptedQuestionCount: 0,
      completedTurns: 0,
      tokenDataAvailable: false,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      totalCostUsd: 0,
      lastActiveAt: null,
    });
    expect(team.unassigned.heatmap).toEqual([
      { date: "2026-11-02", slots: Array.from({ length: 96 }, () => 0) },
    ]);
    expect(team.summary).toEqual({
      totalSeconds: 0,
      sessions: 0,
      questions: 0,
      completedTurns: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      totalCostUsd: 0,
    });
    expect(team.timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  });

  test("rejects an empty or reversed reporting range before projecting data", () => {
    expect(() =>
      buildTeamInsights({
        snapshot: emptySnapshot,
        start: range.end,
        end: range.start,
      }),
    ).toThrow("无效的统计时间范围");
    expect(() =>
      buildTeamInsights({
        snapshot: emptySnapshot,
        start: "not-a-date",
        end: range.end,
      }),
    ).toThrow("无效的统计时间范围");
  });

  test("aggregates questions, accepted turns, tokens, cost, time components, projects, and heatmap", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-02T12:34:56.000Z"));
    const alice = actor("alice", "Alice");
    const snapshot: AdminSnapshot = {
      ...emptySnapshot,
      roles: [
        {
          id: "role-alice",
          name: "Alice",
          role: "member",
          sortOrder: 0,
          createdAt: "2026-11-01T00:00:00.000Z",
          updatedAt: "2026-11-01T00:00:00.000Z",
        },
      ],
      agents: [
        {
          id: "agent-alice",
          provider: "codex",
          cwd: "/workspace/project",
          workspaceId: "workspace-project",
          title: "管理台任务",
          createdAt: "2026-11-02T00:00:00.000Z",
          updatedAt: "2026-11-02T00:09:00.000Z",
          lastActivityAt: "2026-11-02T00:09:00.000Z",
          createdBy: alice,
        },
      ],
      actors: [
        {
          agentId: "agent-alice",
          clientMessageId: "message-1",
          actor: alice,
          recordedAt: "2026-11-02T00:01:00.000Z",
          turnId: "turn-1",
          outcome: "accepted",
          characters: 100,
        },
        {
          agentId: "agent-alice",
          clientMessageId: "message-2",
          actor: alice,
          recordedAt: "2026-11-02T00:08:00.000Z",
          turnId: "turn-2",
          outcome: "rejected",
          characters: 1,
        },
        {
          agentId: "agent-alice",
          clientMessageId: "stale-message",
          actor: alice,
          recordedAt: "2026-11-01T23:59:59.000Z",
          turnId: "stale-turn",
          outcome: "accepted",
          characters: 500,
        },
      ],
      usages: [
        {
          agentId: "agent-alice",
          turnId: "turn-1",
          actor: alice,
          provider: "codex",
          model: "model-a",
          startedAt: "2026-11-02T00:01:00.000Z",
          completedAt: "2026-11-02T00:02:00.000Z",
          usage: { inputTokens: 100, cachedInputTokens: 40, outputTokens: 25, totalCostUsd: 0.01 },
        },
        {
          agentId: "agent-alice",
          turnId: "turn-2",
          actor: alice,
          provider: "codex",
          model: "model-a",
          startedAt: "2026-11-02T00:08:00.000Z",
          completedAt: "2026-11-02T00:09:00.000Z",
          usage: { inputTokens: 200, cachedInputTokens: 60, outputTokens: 50, totalCostUsd: 0.02 },
        },
        {
          agentId: "agent-alice",
          turnId: "stale-turn",
          actor: alice,
          provider: "codex",
          startedAt: "2026-11-01T23:59:59.000Z",
          completedAt: "2026-11-01T23:59:59.000Z",
          usage: { inputTokens: 999, outputTokens: 999, totalCostUsd: 99 },
        },
      ],
      projects: [
        {
          projectId: "project-1",
          rootPath: "/workspace/project",
          displayName: "默认项目",
          customName: "核心项目",
        },
      ],
      workspaces: [
        {
          workspaceId: "workspace-project",
          projectId: "project-1",
          cwd: "/workspace/project",
          displayName: "main",
          title: "主工作区",
        },
      ],
    };

    const team = buildTeamInsights({
      snapshot,
      ...range,
      timeZone: "UTC",
      accountName: "测试账户",
    });
    const member = team.members[0];

    expect(member).toMatchObject({
      id: "role-alice",
      name: "Alice",
      virtual: false,
      seconds: 530,
      sessions: 1,
      questionCount: 2,
      acceptedQuestionCount: 1,
      completedTurns: 2,
      tokenDataAvailable: true,
      inputTokens: 300,
      cachedInputTokens: 100,
      outputTokens: 75,
      totalCostUsd: 0.03,
      lastActiveAt: "2026-11-02T00:09:00.000Z",
    });
    expect(member?.projects).toEqual([
      { key: "核心项目", label: "核心项目", seconds: 530, share: 1 },
    ]);
    expect(member?.accounts).toEqual([
      { key: "测试账户", label: "测试账户", seconds: 530, share: 1 },
    ]);
    expect(member?.timeComponents).toEqual([
      { key: "thinking", label: "思考/阅读", seconds: 330, share: 330 / 530 },
      { key: "agent", label: "AI 运行", seconds: 120, share: 120 / 530 },
      { key: "input", label: "输入表达", seconds: 80, share: 80 / 530 },
    ]);
    expect(member?.heatmap).toHaveLength(1);
    expect(member?.heatmap[0]?.date).toBe("2026-11-02");
    expect(member?.heatmap[0]?.slots).toHaveLength(96);
    expect(member?.heatmap[0]?.slots.reduce((sum, seconds) => sum + seconds, 0)).toBe(530);
    expect(team.summary).toMatchObject({
      totalSeconds: 530,
      sessions: 1,
      questions: 2,
      completedTurns: 2,
      inputTokens: 300,
      cachedInputTokens: 100,
      outputTokens: 75,
      totalCostUsd: 0.03,
    });
  });

  test("caps management distributions at the ten highest-usage rows", () => {
    const alice = actor("alice", "Alice");
    const agents = Array.from({ length: 11 }, (_, index) => {
      const number = index + 1;
      return {
        id: `agent-${number}`,
        provider: "codex",
        cwd: `/workspace/project-${number}`,
        workspaceId: `workspace-${number}`,
        title: `任务 ${number}`,
        createdAt: "2026-11-02T00:00:00.000Z",
        updatedAt: "2026-11-02T00:10:00.000Z",
        lastActivityAt: number === 11 ? "2026-11-02T00:02:00.000Z" : "2026-11-02T00:10:00.000Z",
        createdBy: alice,
      };
    });
    const snapshot: AdminSnapshot = {
      ...emptySnapshot,
      roles: [
        {
          id: "role-alice",
          name: "Alice",
          role: "member",
          sortOrder: 0,
          createdAt: "",
          updatedAt: "",
        },
      ],
      agents,
      actors: agents.map((agent, index) => ({
        agentId: agent.id,
        clientMessageId: `message-${index + 1}`,
        actor: alice,
        recordedAt: "2026-11-02T00:01:00.000Z",
        characters: 1,
      })),
      projects: agents.map((agent, index) => ({
        projectId: `project-${index + 1}`,
        rootPath: agent.cwd,
        displayName: `项目 ${index + 1}`,
      })),
      workspaces: agents.map((agent, index) => ({
        workspaceId: agent.workspaceId ?? "",
        projectId: `project-${index + 1}`,
        cwd: agent.cwd,
        displayName: `工作区 ${index + 1}`,
      })),
    };

    const member = buildTeamInsights({ snapshot, ...range }).members[0];

    expect(member?.projects).toHaveLength(10);
    expect(member?.accounts).toHaveLength(1);
    expect(member?.sessionDistribution).toHaveLength(10);
    expect(member?.projects.map((entry) => entry.key)).not.toContain("项目 11");
    expect(member?.sessionDistribution.map((entry) => entry.key)).not.toContain("agent-11");
    expect(member?.projects.every((entry) => entry.seconds > 0)).toBe(true);
  });
});

describe("admin data persistence and recovery", () => {
  test("loads only valid records from missing, malformed, and mixed JSONL data", async () => {
    const home = await createTempDir("paseo-admin-data-lane-y-", { cleanup: "manual" });
    directories.push(home);
    await Promise.all([
      mkdir(path.join(home, "agents", "nested"), { recursive: true }),
      mkdir(path.join(home, "agent-actors"), { recursive: true }),
      mkdir(path.join(home, "agent-usage"), { recursive: true }),
      mkdir(path.join(home, "projects"), { recursive: true }),
      mkdir(path.join(home, "admin"), { recursive: true }),
    ]);
    await Promise.all([
      writeFile(
        path.join(home, "agents", "nested", "valid.json"),
        JSON.stringify({
          id: "agent-valid",
          provider: "codex",
          cwd: "/workspace/valid",
          createdAt: "2026-11-02T00:00:00.000Z",
          updatedAt: "2026-11-02T00:01:00.000Z",
        }),
      ),
      writeFile(path.join(home, "agents", "bad.json"), "not-json"),
      writeFile(
        path.join(home, "agent-actors", "agent-valid.json"),
        JSON.stringify({
          entries: [
            {
              actor: { clientId: "alice", clientName: "Alice" },
              recordedAt: "2026-11-02T00:00:01.000Z",
              clientMessageId: "message-valid",
            },
            { actor: { clientId: 7 }, recordedAt: "invalid" },
            "not-an-entry",
          ],
        }),
      ),
      writeFile(
        path.join(home, "agent-usage", "agent-valid.json"),
        JSON.stringify({
          entries: [
            {
              actor: { clientId: "alice", clientName: "Alice" },
              turnId: "turn-valid",
              startedAt: "2026-11-02T00:00:01.000Z",
              completedAt: "2026-11-02T00:00:02.000Z",
              usage: { inputTokens: 7 },
            },
            { actor: {}, turnId: "missing-required-fields" },
          ],
        }),
      ),
      writeFile(path.join(home, "projects", "projects.json"), "{}"),
      writeFile(path.join(home, "projects", "workspaces.json"), "broken"),
      writeFile(
        path.join(home, "admin", "roles.json"),
        JSON.stringify([
          {
            id: "role-active",
            name: "Active",
            role: "member",
            createdAt: "",
            updatedAt: "",
          },
          {
            id: "role-deleted",
            name: "Deleted",
            role: "member",
            createdAt: "",
            updatedAt: "",
            deletedAt: "2026-11-02T00:00:00.000Z",
          },
          { id: 3, name: "ignored" },
        ]),
      ),
      writeFile(
        path.join(home, "admin", "ownership-audit.jsonl"),
        [
          JSON.stringify({
            agentId: "agent-valid",
            from: null,
            to: { clientId: "alice", clientName: "Alice" },
            changedAt: "2026-11-02T00:00:00.000Z",
            operator: "admin",
          }),
          "not-json",
          JSON.stringify({ agentId: "missing-to", changedAt: "2026-11-02T00:00:00.000Z" }),
        ].join("\n"),
      ),
    ]);

    const snapshot = await loadAdminSnapshot(home);

    expect(snapshot.agents).toEqual([
      expect.objectContaining({ id: "agent-valid", cwd: "/workspace/valid" }),
    ]);
    expect(snapshot.actors).toEqual([
      expect.objectContaining({ agentId: "agent-valid", clientMessageId: "message-valid" }),
    ]);
    expect(snapshot.usages).toEqual([
      expect.objectContaining({ agentId: "agent-valid", turnId: "turn-valid" }),
    ]);
    expect(snapshot.projects).toEqual([]);
    expect(snapshot.workspaces).toEqual([]);
    expect(snapshot.roles).toEqual([expect.objectContaining({ id: "role-active" })]);
    expect(snapshot.deletedRoleNames).toEqual(["Deleted"]);
    expect(snapshot.ownershipAudit).toEqual([
      expect.objectContaining({ agentId: "agent-valid", operator: "admin" }),
    ]);
  });

  test("uses a controlled clock for role updates, tombstones discovered names, and preserves order", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-02T12:34:56.000Z"));
    const home = await createTempDir("paseo-admin-role-lane-y-", { cleanup: "manual" });
    directories.push(home);

    await expect(upsertRole(home, "   ")).rejects.toThrow("角色名称不能为空");
    const first = await upsertRole(home, "  Alice  ", "admin");
    expect(first).toMatchObject({
      name: "Alice",
      role: "admin",
      sortOrder: 0,
      createdAt: "2026-11-02T12:34:56.000Z",
      updatedAt: "2026-11-02T12:34:56.000Z",
    });
    vi.setSystemTime(new Date("2026-11-02T12:35:56.000Z"));
    const updated = await upsertRole(home, "Alice", "member");
    expect(updated).toMatchObject({
      id: first.id,
      name: "Alice",
      role: "member",
      createdAt: first.createdAt,
      updatedAt: "2026-11-02T12:35:56.000Z",
    });

    expect(await deleteRole(home, "missing-role")).toBe(false);
    expect(await deleteRole(home, "missing-role", "  Ghost  ")).toBe(true);
    expect(await loadRoles(home)).toEqual([
      expect.objectContaining({ id: first.id, name: "Alice", role: "member" }),
    ]);
    expect(discoverRoles(await loadAdminSnapshot(home)).map((role) => role.name)).toEqual([
      "Alice",
    ]);
    expect((await loadAdminSnapshot(home)).deletedRoleNames).toEqual(["Ghost"]);

    const second = await upsertRole(home, "Bob", "member");
    const ordered = await reorderRoles(home, ["unknown", second.id, first.id]);
    expect(ordered.map((role) => role.name)).toEqual(["Bob", "Alice"]);
    expect(ordered.map((role) => role.sortOrder)).toEqual([0, 1]);
  });

  test("appends valid ownership audit entries and ignores invalid lines during recovery", async () => {
    const home = await createTempDir("paseo-admin-audit-lane-y-", { cleanup: "manual" });
    directories.push(home);
    await expect(loadOwnershipAudit(home)).resolves.toEqual([]);
    await appendOwnershipAudit(home, {
      agentId: "agent-1",
      from: null,
      to: actor("alice", "Alice"),
      changedAt: "2026-11-02T00:00:00.000Z",
      operator: "admin",
    });
    await writeFile(
      path.join(home, "admin", "ownership-audit.jsonl"),
      `${await readFile(path.join(home, "admin", "ownership-audit.jsonl"), "utf8")}broken\n`,
    );

    const entries = await loadOwnershipAudit(home);
    expect(entries).toEqual([
      {
        agentId: "agent-1",
        from: null,
        to: actor("alice", "Alice"),
        changedAt: "2026-11-02T00:00:00.000Z",
        operator: "admin",
      },
    ]);
  });

  test("builds title rows for visible agents and omits internal agents", () => {
    const snapshot: AdminSnapshot = {
      ...emptySnapshot,
      agents: [
        {
          id: "agent-visible",
          provider: "codex",
          cwd: "/workspace/visible",
          workspaceId: "workspace-visible",
          title: "Visible task",
          createdAt: "2026-11-02T00:00:00.000Z",
          updatedAt: "2026-11-02T00:01:00.000Z",
          lastActivityAt: "2026-11-02T00:02:00.000Z",
          createdBy: actor("alice", "Alice"),
        },
        {
          id: "agent-internal",
          provider: "codex",
          cwd: "/workspace/internal",
          title: "Hidden task",
          createdAt: "2026-11-02T00:00:00.000Z",
          updatedAt: "2026-11-02T00:10:00.000Z",
          internal: true,
        },
      ],
      workspaces: [
        {
          workspaceId: "workspace-visible",
          projectId: "project-1",
          cwd: "/workspace/visible",
          displayName: "visible",
          title: "Visible workspace",
        },
        {
          workspaceId: "workspace-empty",
          projectId: "project-1",
          cwd: "/workspace/empty",
          displayName: "empty",
          title: "Empty workspace",
          createdBy: actor("bob", "Bob"),
          updatedAt: "2026-11-02T00:03:00.000Z",
        },
      ],
      ownershipAudit: [
        {
          agentId: "agent-visible",
          from: null,
          to: actor("bob", "Bob"),
          changedAt: "2026-11-02T00:02:00.000Z",
          operator: "admin",
        },
      ],
    };

    expect(buildTitleMap(snapshot)).toEqual([
      expect.objectContaining({
        agentId: "",
        workspaceId: "workspace-empty",
        ownerName: "Bob",
        ownerSource: "role",
      }),
      expect.objectContaining({
        agentId: "agent-visible",
        workspaceId: "workspace-visible",
        ownerName: "Alice",
        ownerSource: "manual",
      }),
    ]);
  });
});
