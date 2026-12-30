import { describe, expect, it } from "vitest";
import type { TeamInsights, TeamMemberInsights } from "@getpaseo/protocol/team-insights";
import {
  buildTeamInsightsRequest,
  buildTeamInsightsRequestForRange,
  classifyTeamHosts,
  createTeamDateRange,
  describeUnavailableTeamHosts,
  formatTeamDateRange,
  formatTeamHostLoadFailure,
  mergeTeamInsightsForHosts,
  selectTeamMember,
} from "./team-screen-model";

function heatmapSlots(first = 0, second = 0): number[] {
  return [first, second, ...Array.from({ length: 94 }, () => 0)];
}

function member(overrides: Partial<TeamMemberInsights> = {}): TeamMemberInsights {
  return {
    id: "user-1",
    name: "同一用户",
    virtual: false,
    seconds: 0,
    sessions: 0,
    projects: [],
    accounts: [],
    timeComponents: [],
    sessionDistribution: [],
    questionCount: 0,
    acceptedQuestionCount: 0,
    completedTurns: 0,
    tokenDataAvailable: false,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    totalCostUsd: 0,
    lastActiveAt: null,
    heatmap: [],
    ...overrides,
  };
}

function teamWithMembers(
  members: TeamMemberInsights[],
  unassigned = member({ id: "unassigned", name: "未分配" }),
): TeamInsights {
  return {
    generatedAt: "2027-01-02T00:00:00.000Z",
    start: "2026-12-30T00:00:00.000Z",
    end: "2027-01-02T00:00:00.000Z",
    timeZone: "Asia/Shanghai",
    members,
    unassigned,
    summary: {
      totalSeconds: members.reduce((sum, entry) => sum + entry.seconds, 0) + unassigned.seconds,
      sessions: members.reduce((sum, entry) => sum + entry.sessions, 0) + unassigned.sessions,
      questions:
        members.reduce((sum, entry) => sum + entry.questionCount, 0) + unassigned.questionCount,
      completedTurns:
        members.reduce((sum, entry) => sum + entry.completedTurns, 0) + unassigned.completedTurns,
      inputTokens:
        members.reduce((sum, entry) => sum + entry.inputTokens, 0) + unassigned.inputTokens,
      cachedInputTokens:
        members.reduce((sum, entry) => sum + entry.cachedInputTokens, 0) +
        unassigned.cachedInputTokens,
      outputTokens:
        members.reduce((sum, entry) => sum + entry.outputTokens, 0) + unassigned.outputTokens,
      totalCostUsd:
        members.reduce((sum, entry) => sum + entry.totalCostUsd, 0) + unassigned.totalCostUsd,
    },
  };
}

describe("team screen model upstream AI70", () => {
  it("merges repeated users while keeping session keys scoped to their host", () => {
    const first = member({
      seconds: 60,
      sessions: 1,
      projects: [{ key: "project-a", label: "同一项目", seconds: 60, share: 1 }],
      sessionDistribution: [{ key: "session-1", label: "同一会话", seconds: 60, share: 1 }],
    });
    const repeated = member({
      seconds: 30,
      sessions: 1,
      projects: [{ key: "project-b", label: "同一项目", seconds: 30, share: 1 }],
      sessionDistribution: [{ key: "session-1", label: "同一会话", seconds: 30, share: 1 }],
    });
    const otherHost = member({
      seconds: 10,
      sessions: 1,
      projects: [{ key: "project-a", label: "同一项目", seconds: 10, share: 1 }],
      sessionDistribution: [{ key: "session-1", label: "同一会话", seconds: 10, share: 1 }],
    });

    const merged = mergeTeamInsightsForHosts([
      { serverId: "host-a", label: "办公室", team: teamWithMembers([first]) },
      { serverId: "host-a", label: "办公室", team: teamWithMembers([repeated]) },
      { serverId: "host-b", label: "家里", team: teamWithMembers([otherHost]) },
    ]);

    expect(merged?.members).toHaveLength(1);
    expect(merged?.members[0]).toMatchObject({ id: "user-1", seconds: 100, sessions: 3 });
    expect(merged?.members[0]?.accounts).toEqual([
      { key: "host-a", label: "办公室", seconds: 90, share: 0.9 },
      { key: "host-b", label: "家里", seconds: 10, share: 0.1 },
    ]);
    expect(merged?.members[0]?.projects).toEqual([
      { key: "同一项目", label: "同一项目", seconds: 100, share: 1 },
    ]);
    expect(merged?.members[0]?.sessionDistribution).toEqual([
      { key: "host-a:session-1", label: "同一会话", seconds: 90, share: 0.9 },
      { key: "host-b:session-1", label: "同一会话", seconds: 10, share: 0.1 },
    ]);
  });

  it("combines heatmap slots, keeps the newest activity, and omits non-positive buckets", () => {
    const merged = mergeTeamInsightsForHosts([
      {
        serverId: "host-a",
        label: "办公室",
        team: teamWithMembers([
          member({
            seconds: 100,
            tokenDataAvailable: false,
            inputTokens: 4,
            lastActiveAt: "2027-01-01T09:00:00.000Z",
            projects: [
              { key: "empty", label: "空项目", seconds: 0, share: 0 },
              { key: "work", label: "工作", seconds: 100, share: 1 },
            ],
            heatmap: [{ date: "2027-01-01", slots: heatmapSlots(1, 2) }],
          }),
        ]),
      },
      {
        serverId: "host-b",
        label: "家里",
        team: teamWithMembers([
          member({
            seconds: 50,
            tokenDataAvailable: true,
            inputTokens: 6,
            lastActiveAt: "2027-01-01T10:00:00.000Z",
            projects: [{ key: "negative", label: "忽略", seconds: -1, share: 0 }],
            heatmap: [{ date: "2027-01-01", slots: heatmapSlots(3, 4) }],
          }),
        ]),
      },
    ]);

    expect(merged?.members[0]).toMatchObject({
      seconds: 150,
      tokenDataAvailable: true,
      inputTokens: 10,
      lastActiveAt: "2027-01-01T10:00:00.000Z",
    });
    expect(merged?.members[0]?.projects).toEqual([
      { key: "工作", label: "工作", seconds: 100, share: 2 / 3 },
    ]);
    expect(merged?.members[0]?.heatmap).toEqual([
      { date: "2027-01-01", slots: heatmapSlots(4, 6) },
    ]);
  });

  it("classifies idle, unknown, and unsupported hosts and reports pending state precisely", () => {
    const hosts = [
      { serverId: "idle", label: "待机" },
      { serverId: "unknown-status", label: "未知状态" },
      { serverId: "unknown-feature", label: "未知版本" },
      { serverId: "old", label: "旧 Host" },
      { serverId: "offline", label: "离线" },
    ];
    const classification = classifyTeamHosts({
      hosts,
      connectionStatuses: new Map([
        ["idle", "idle"],
        ["unknown-feature", "online"],
        ["old", "online"],
        ["offline", "offline"],
      ]),
      featureAvailability: new Map([
        ["unknown-feature", null],
        ["old", false],
      ]),
    });

    expect(classification).toEqual({
      ready: [],
      unsupported: [hosts[3]],
      pending: [hosts[0], hosts[1], hosts[2]],
      offline: [hosts[4]],
    });
    expect(
      describeUnavailableTeamHosts({
        unsupported: [],
        pending: classification.pending,
        offline: classification.offline,
      }),
    ).toBe("正在等待 Host 版本信息，请稍后重试。");
    expect(
      formatTeamHostLoadFailure([
        { label: "待机", error: { code: "ETIMEDOUT" } },
        { label: "旧 Host", error: new Error("版本过旧") },
      ]),
    ).toBe("团队数据加载失败：待机：[object Object]；旧 Host：版本过旧");
  });

  it("builds a cross-year inclusive range and preserves an explicit timezone", () => {
    const range = createTeamDateRange(3, new Date(2027, 0, 1, 23, 45).getTime());
    expect(range).toEqual({ startDate: "2026-12-30", endDate: "2027-01-01", days: 3 });
    expect(formatTeamDateRange(range)).toBe("2026.12.30–2027.01.01 · 3 天");

    const request = buildTeamInsightsRequestForRange({
      range,
      timeZone: "America/Los_Angeles",
    });
    expect(request).toEqual({
      start: new Date("2026-12-30T00:00:00").toISOString(),
      end: new Date(new Date("2027-01-01T00:00:00").getTime() + 86_400_000 - 1).toISOString(),
      timeZone: "America/Los_Angeles",
    });
    expect(
      buildTeamInsightsRequest({
        days: 2,
        nowMs: Date.parse("2027-01-01T00:30:00.000Z"),
        timeZone: "UTC",
      }),
    ).toEqual({
      start: "2026-12-30T00:30:00.000Z",
      end: "2027-01-01T00:30:00.000Z",
      timeZone: "UTC",
    });
  });

  it("returns null for no host data and falls back to the unassigned member", () => {
    expect(mergeTeamInsightsForHosts([])).toBeNull();
    const emptyTeam = teamWithMembers([], member({ id: "unassigned", name: "未分配" }));
    expect(selectTeamMember(emptyTeam, "missing")).toMatchObject({
      id: "unassigned",
      name: "未分配",
    });
  });
});
