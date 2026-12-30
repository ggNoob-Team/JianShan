import { describe, expect, it } from "vitest";
import {
  applyQuickInputModelOrdering,
  groupQuickInputSessions,
  quickInputModelSeedFromSession,
  quickInputSessionKey,
  rankQuickInputSessions,
  selectQuickInputModelSeedSession,
  type QuickInputSession,
} from "./model";
import { classifyQuickInputRouteError } from "./route-errors";
import {
  resetQuickInputLaunchGateForTests,
  consumeQuickInputLaunch,
  hasQuickInputLaunchBeenConsumed,
} from "./launch-gate";

function session(overrides: Partial<QuickInputSession> = {}): QuickInputSession {
  return {
    serverId: "server-a",
    agentId: "agent-a",
    workspaceId: "workspace-a",
    title: "Deploy service",
    workspaceName: "Checkout",
    projectName: "Payments",
    cwd: "/repo/payments",
    status: "idle",
    isRunning: false,
    requiresAttention: false,
    pendingPermissionCount: 0,
    lastActivityAt: new Date("2026-12-20T12:00:00.000Z"),
    labels: { team: "payments" },
    hostLabel: "Laptop",
    provider: "codex",
    model: "gpt-5",
    thinkingOptionId: "medium",
    ...overrides,
  };
}

describe("quick input model boundaries", () => {
  it("uses an active workspace session before a newer same-host session", () => {
    const workspace = session({
      agentId: "workspace",
      model: "workspace-model",
      lastActivityAt: new Date("2026-12-19"),
    });
    const newer = session({
      agentId: "newer",
      workspaceId: "other",
      model: "newer-model",
      lastActivityAt: new Date("2026-12-21"),
    });

    expect(
      selectQuickInputModelSeedSession([newer, workspace], {
        serverId: "server-a",
        workspaceId: "workspace-a",
      }),
    ).toBe(workspace);
    expect(
      selectQuickInputModelSeedSession([newer], { serverId: "server-a", workspaceId: "missing" }),
    ).toBe(newer);
    expect(
      selectQuickInputModelSeedSession([workspace], { serverId: null, workspaceId: "workspace-a" }),
    ).toBeNull();
  });

  it("does not select a session that has no model and projects a model seed exactly", () => {
    const withoutModel = session({ model: null });
    expect(
      selectQuickInputModelSeedSession([withoutModel], {
        serverId: "server-a",
        workspaceId: "workspace-a",
      }),
    ).toBeNull();
    expect(quickInputModelSeedFromSession(session())).toEqual({
      provider: "codex",
      model: "gpt-5",
      thinkingOptionId: "medium",
    });
    expect(quickInputModelSeedFromSession(null)).toBeNull();
  });

  it("groups active, recent, and old sessions with attention ahead of running activity", () => {
    const now = new Date("2026-12-28T12:00:00.000Z").getTime();
    const sections = groupQuickInputSessions(
      [
        session({ agentId: "old", lastActivityAt: new Date(now - 8 * 24 * 60 * 60 * 1000) }),
        session({ agentId: "running", isRunning: true, lastActivityAt: new Date(now - 60_000) }),
        session({
          agentId: "attention",
          requiresAttention: true,
          lastActivityAt: new Date(now - 2 * 24 * 60 * 60 * 1000),
        }),
        session({ agentId: "recent", lastActivityAt: new Date(now - 60 * 60 * 1000) }),
      ],
      now,
    );

    expect(sections.map((section) => section.id)).toEqual(["active", "recent", "other"]);
    expect(sections[0]?.sessions.map((item) => item.agentId)).toEqual(["attention", "running"]);
    expect(sections[1]?.sessions.map((item) => item.agentId)).toEqual(["recent"]);
    expect(sections[2]?.sessions.map((item) => item.agentId)).toEqual(["old"]);
  });

  it("matches Han bigrams and reports low confidence for a keyword-only match", () => {
    const result = rankQuickInputSessions({
      sessions: [session({ title: "Release", labels: { team: "payments", language: "代码库" } })],
      query: "代码 repo",
    });
    expect(result.results).toHaveLength(1);
    expect(result.results[0]?.reason).toBe("keyword");
    expect(result.confidence).toBe("low");
    expect(result.results.map((item) => quickInputSessionKey(item.session))).toEqual([
      "server-a:agent-a",
    ]);
  });

  it("deduplicates model ordering and preserves unmatched local results", () => {
    const alpha = session({ agentId: "alpha", title: "Alpha" });
    const beta = session({ agentId: "beta", title: "Beta" });
    const ranking = rankQuickInputSessions({ sessions: [alpha, beta], query: "alpha" });
    const ordered = applyQuickInputModelOrdering({
      sessions: [alpha, beta],
      results: ranking.results,
      orderedKeys: ["server-a:beta", "server-a:beta", "server-a:unknown"],
      reason: "recent",
    });

    expect(ordered.map((item) => item.session.agentId)).toEqual(["beta", "alpha"]);
    expect(ordered[0]).toMatchObject({ reason: "recent", matchedText: null, modelRanked: true });
  });
});

describe("quick input route state", () => {
  it("prefers an explicit non-unknown code and preserves provider metadata", () => {
    expect(
      classifyQuickInputRouteError({ errorCode: "unavailable", errorProvider: "  claude  " }),
    ).toEqual({ code: "unavailable", provider: "  claude  " });
    expect(classifyQuickInputRouteError({ errorCode: "unknown", errorProvider: "" })).toEqual({
      code: "unknown",
      provider: null,
    });
  });

  it("recognizes timeout and authentication messages from non-Error values", () => {
    expect(classifyQuickInputRouteError("deadline exceeded")).toEqual({
      code: "timeout",
      provider: null,
    });
    expect(classifyQuickInputRouteError("unauthorized")).toEqual({
      code: "auth",
      provider: null,
    });
  });
});

describe("quick input launch gate", () => {
  it("consumes once and can be reset by isolated tests", () => {
    resetQuickInputLaunchGateForTests();
    expect(hasQuickInputLaunchBeenConsumed()).toBe(false);
    consumeQuickInputLaunch();
    consumeQuickInputLaunch();
    expect(hasQuickInputLaunchBeenConsumed()).toBe(true);
    resetQuickInputLaunchGateForTests();
    expect(hasQuickInputLaunchBeenConsumed()).toBe(false);
  });
});
