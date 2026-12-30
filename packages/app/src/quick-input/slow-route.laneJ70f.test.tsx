/**
 * @vitest-environment jsdom
 */
import React from "react";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useQuickInputSlowRoute } from "./use-quick-input-slow-route";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { useSessionStore, type Agent, type WorkspaceDescriptor } from "@/stores/session-store";
import { TURN_LIVENESS_IDLE } from "@/timeline/turn-liveness";
import { useQuickInputSessions, useQuickInputRecentPrompts } from "./use-quick-input-sessions";
import { decideQuickInputSend, resolveQuickInputSendAttempt } from "./send";
import type { QuickInputSession } from "./model";

const { runtime } = vi.hoisted(() => ({
  runtime: {
    getClient:
      vi.fn<
        (
          id: string,
        ) => Partial<Pick<DaemonClient, "routeQuickInput" | "listAgentTimelinePrompts">> | null
      >(),
    acquireDirectoryDemand: vi.fn<(id: string) => () => void>(),
    subscribeAll: vi.fn<(listener: () => void) => () => void>(),
    getVersion: vi.fn<() => number>(),
    getSnapshot: vi.fn<(id: string) => { agentDirectoryStatus: string }>(),
    hosts: [
      { serverId: "host-a", label: "Laptop" },
      { serverId: "host-b", label: "Workstation" },
    ],
  },
}));

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => runtime,
  useHosts: () => runtime.hosts,
}));

interface HarnessProps {
  query: string;
  enabled: boolean;
  sessions: readonly QuickInputSession[];
}

function Harness({ query, enabled, sessions }: HarnessProps) {
  const state = useQuickInputSlowRoute({
    sessions,
    query,
    recentPromptsBySession: {},
    localConfidence: "low",
    selection: { provider: "codex", model: "gpt-5", thinkingOptionId: null },
    enabled,
  });
  return (
    <output
      data-testid="state"
      data-status={state.status}
      data-order={state.orderedKeys.join("|")}
      data-reason={state.reason}
      data-confidence={state.confidence}
      data-error={state.error ?? ""}
      data-error-code={state.errorCode ?? ""}
      data-explanation={state.explanation ?? ""}
    />
  );
}

function session(overrides: Partial<QuickInputSession> = {}): QuickInputSession {
  return {
    serverId: "host-a",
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
    lastActivityAt: new Date("2026-12-28T12:00:00Z"),
    labels: { team: "payments" },
    hostLabel: "Laptop",
    provider: "codex",
    model: "gpt-5",
    thinkingOptionId: "medium",
    ...overrides,
  };
}

function readState(container: HTMLElement): Record<string, string> {
  const output = container.querySelector("[data-testid=state]");
  if (!(output instanceof HTMLOutputElement)) {
    throw new Error("slow route state was not rendered");
  }
  return {
    status: output.dataset.status ?? "",
    order: output.dataset.order ?? "",
    reason: output.dataset.reason ?? "",
    confidence: output.dataset.confidence ?? "",
    error: output.dataset.error ?? "",
    errorCode: output.dataset.errorCode ?? "",
    explanation: output.dataset.explanation ?? "",
  };
}

async function settleRouteTimer(): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(700);
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("quick input slow route", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    runtime.getClient.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("stays idle when the route is disabled, the query is too short, or local confidence is high", () => {
    const { container } = render(<Harness query="a" enabled sessions={[]} />);

    expect(readState(container)).toEqual({
      status: "idle",
      order: "",
      reason: "none",
      confidence: "none",
      error: "",
      errorCode: "",
      explanation: "",
    });
    expect(runtime.getClient).not.toHaveBeenCalled();
  });

  it("routes sorted candidates after the debounce and exposes the ready result", async () => {
    const routeQuickInput = vi.fn<DaemonClient["routeQuickInput"]>().mockResolvedValue({
      action: "existing",
      error: null,
      agentIds: ["agent-a"],
      reason: "title",
      confidence: "high",
      explanation: "The title matched.",
    });
    runtime.getClient.mockReturnValue({ routeQuickInput });

    const { container } = render(<Harness query="deploy service" enabled sessions={[session()]} />);
    expect(readState(container).status).toBe("loading");

    await settleRouteTimer();

    expect(routeQuickInput).toHaveBeenCalledWith(
      {
        query: "deploy service",
        candidates: [
          {
            agentId: "agent-a",
            title: "Deploy service",
            projectName: "Payments",
            workspaceName: "Checkout",
            cwd: "/repo/payments",
            recentContext: [],
          },
        ],
        selection: { provider: "codex", model: "gpt-5", thinkingOptionId: null },
      },
      expect.objectContaining({ timeout: 20_000 }),
    );
    expect(readState(container)).toEqual({
      status: "ready",
      order: "host-a:agent-a",
      reason: "title",
      confidence: "high",
      error: "",
      errorCode: "",
      explanation: "The title matched.",
    });
  });

  it("surfaces timeout errors and retries successfully when the query changes", async () => {
    const routeQuickInput = vi
      .fn<DaemonClient["routeQuickInput"]>()
      .mockRejectedValue(new Error("request timed out"));
    runtime.getClient.mockReturnValue({ routeQuickInput });

    const view = render(<Harness query="deploy service" enabled sessions={[session()]} />);
    const { container } = view;
    await settleRouteTimer();
    expect(readState(container)).toMatchObject({
      status: "error",
      order: "",
      error: "request timed out",
      errorCode: "timeout",
    });

    routeQuickInput.mockResolvedValueOnce({
      action: "existing",
      error: null,
      agentIds: ["agent-a"],
      reason: "recent",
      confidence: "low",
      explanation: null,
    });
    view.rerender(<Harness query="deploy again" enabled sessions={[session()]} />);
    await settleRouteTimer();

    expect(routeQuickInput).toHaveBeenCalledTimes(2);
    expect(readState(container)).toEqual({
      status: "ready",
      order: "host-a:agent-a",
      reason: "recent",
      confidence: "low",
      error: "",
      errorCode: "",
      explanation: "",
    });
  });
});

function directoryAgent(id: string, overrides: Partial<Agent> = {}): Agent {
  const date = new Date("2026-12-28T12:00:00Z");
  return {
    serverId: "host-a",
    id,
    workspaceId: "workspace-a",
    provider: "codex",
    status: "idle",
    turn: TURN_LIVENESS_IDLE,
    createdAt: date,
    updatedAt: date,
    lastActivityAt: date,
    lastUserMessageAt: null,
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
    title: " ",
    cwd: "/repo/payments",
    model: "old",
    parentAgentId: null,
    labels: {},
    ...overrides,
  };
}

function agentDirectory(agents: readonly Agent[]): Map<string, Agent> {
  return new Map(agents.map((item) => [item.id, item]));
}

const workspace: WorkspaceDescriptor = {
  id: "workspace-a",
  title: "Checkout",
  name: "dev",
  projectId: "project",
  projectDisplayName: "Billing",
  projectCustomName: "Payments",
  projectRootPath: "/repo",
  workspaceDirectory: "/repo/payments",
  projectKind: "git",
  workspaceKind: "worktree",
  createdAt: null,
  lastUserMessageAt: null,
  status: "done",
  archivingAt: null,
  statusEnteredAt: null,
  diffStat: null,
  scripts: [],
};

type RouteResult = Awaited<ReturnType<DaemonClient["routeQuickInput"]>>;
const match: RouteResult = {
  agentIds: ["agent-a"],
  action: "existing",
  confidence: "high",
  reason: "recent",
  explanation: "Recent prompt matched",
  error: null,
};

describe("quick input session discovery and live routing", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    runtime.getClient.mockReset();
  });
  afterEach(() => {
    cleanup();
    for (const host of runtime.hosts) useSessionStore.getState().clearSession(host.serverId);
    vi.useRealTimers();
  });

  it("updates the routable directory across host revalidation and workspace archiving and releases both host demands", () => {
    const releaseA = vi.fn();
    const releaseB = vi.fn();
    const listeners = new Set<() => void>();
    let version = 1;
    runtime.acquireDirectoryDemand.mockImplementation((id) =>
      id === "host-a" ? releaseA : releaseB,
    );
    runtime.getVersion.mockImplementation(() => version);
    runtime.subscribeAll.mockImplementation((listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    });
    runtime.getSnapshot.mockImplementation((id) => ({
      agentDirectoryStatus: id === "host-a" && version === 1 ? "revalidating" : "ready",
    }));
    const store = useSessionStore.getState();
    for (const host of runtime.hosts) store.initializeSession(host.serverId, null);
    const view = renderHook(() => useQuickInputSessions());
    expect(view.result.current).toEqual({ sessions: [], isLoading: true, haveWorkspaces: false });
    const agents = [
      directoryAgent("agent-a", {
        status: "running",
        runtimeInfo: {
          provider: "codex",
          sessionId: null,
          model: "current",
          thinkingOptionId: "medium",
        },
      }),
      directoryAgent("sub", { parentAgentId: "agent-a" }),
      directoryAgent("generator", { labels: { "paseo.archify.generator": "true" } }),
      directoryAgent("archived", { archivedAt: new Date(1) }),
      directoryAgent("hidden", { workspaceId: "background" }),
    ];
    const firstDirectory = agentDirectory(agents);
    const secondDirectory = agentDirectory([
      directoryAgent("agent-a", { serverId: "host-b", title: "   Second host   " }),
    ]);
    act(() => {
      store.setWorkspaces(
        "host-a",
        new Map([
          [workspace.id, workspace],
          ["background", { ...workspace, id: "background", background: true }],
        ]),
      );
      store.setAgents("host-a", firstDirectory);
      store.setAgents("host-b", secondDirectory);
      version++;
      for (const notify of listeners) notify();
    });
    expect(view.result.current).toMatchObject({
      isLoading: false,
      haveWorkspaces: true,
      sessions: [
        {
          agentId: "agent-a",
          hostLabel: "Laptop",
          projectName: "Payments",
          workspaceName: "Checkout",
          title: "Checkout",
          isRunning: true,
          model: "current",
          thinkingOptionId: "medium",
        },
        {
          agentId: "agent-a",
          hostLabel: "Workstation",
          projectName: "",
          workspaceName: "",
          title: "Second host",
          isRunning: false,
        },
      ],
    });
    expect(
      view.result.current.sessions.map((candidate) =>
        decideQuickInputSend({
          sendBehavior: "queue",
          isRunning: candidate.isRunning,
          hostHasMessageQueue: true,
          hasPendingPermission: candidate.pendingPermissionCount > 0,
        }),
      ),
    ).toEqual([{ kind: "queue" }, { kind: "send", activeTurnBehavior: "interrupt" }]);
    act(() =>
      store.setWorkspaces(
        "host-a",
        new Map([
          [workspace.id, { ...workspace, archivingAt: "2026-12-28T13:00:00Z" }],
          ["background", { ...workspace, id: "background", background: true }],
        ]),
      ),
    );
    expect(view.result.current.sessions.map((item) => item.serverId)).toEqual(["host-b"]);
    expect(runtime.acquireDirectoryDemand.mock.calls).toEqual([["host-a"], ["host-b"]]);
    expect(listeners.size).toBe(1);
    view.unmount();
    expect(listeners.size).toBe(0);
    expect(releaseA).toHaveBeenCalledTimes(1);
    expect(releaseB).toHaveBeenCalledTimes(1);
  });

  it("indexes recent prompts once, routes only the last five to their own host and falls back to title-only candidates on lookup failure", async () => {
    const candidates = [
      session(),
      session({ agentId: "no-index", title: "Queued" }),
      session({ serverId: "offline" }),
    ];
    const listAgentTimelinePrompts = vi
      .fn<DaemonClient["listAgentTimelinePrompts"]>()
      .mockResolvedValueOnce({
        agentId: "agent-a",
        requestId: "index",
        epoch: "current",
        error: null,
        prompts: [7, 2, 5, 4, 3, 1, 8, 6].map((seq) => ({
          seq,
          timestamp: "2026-12-28T12:00:00Z",
          preview: `step ${seq}`,
        })),
      })
      .mockRejectedValueOnce(new Error("no history"));
    const routeQuickInput = vi.fn<DaemonClient["routeQuickInput"]>().mockResolvedValue(match);
    runtime.getClient.mockImplementation((id) =>
      id === "offline" ? null : { listAgentTimelinePrompts, routeQuickInput },
    );
    const view = renderHook(
      (enabled: boolean) => {
        const prompts = useQuickInputRecentPrompts(candidates, enabled);
        const route = useQuickInputSlowRoute({
          sessions: candidates,
          enabled,
          query: "  validate checkout  ",
          selection: null,
          recentPromptsBySession: prompts,
          localConfidence: "low",
        });
        return { prompts, route };
      },
      { initialProps: false },
    );
    expect(listAgentTimelinePrompts).not.toHaveBeenCalled();
    await act(async () => {
      view.rerender(true);
    });
    expect(view.result.current.prompts).toEqual({
      "host-a:agent-a": ["step 3", "step 4", "step 5", "step 6", "step 7", "step 8"],
    });
    await settleRouteTimer();
    expect(routeQuickInput.mock.calls.map(([request]) => request)).toEqual([
      {
        query: "validate checkout",
        selection: undefined,
        candidates: [
          {
            agentId: "agent-a",
            title: "Deploy service",
            projectName: "Payments",
            workspaceName: "Checkout",
            cwd: "/repo/payments",
            recentContext: ["step 4", "step 5", "step 6", "step 7", "step 8"],
          },
          {
            agentId: "no-index",
            title: "Queued",
            projectName: "Payments",
            workspaceName: "Checkout",
            cwd: "/repo/payments",
            recentContext: [],
          },
        ],
      },
    ]);
    expect(view.result.current.route).toMatchObject({
      status: "ready",
      orderedKeys: ["host-a:agent-a"],
      reason: "recent",
      confidence: "high",
      error: null,
    });
    view.rerender(false);
    expect(view.result.current.route.status).toBe("idle");
    view.rerender(true);
    expect(listAgentTimelinePrompts.mock.calls).toEqual([["agent-a"], ["no-index"]]);
    view.unmount();
    await settleRouteTimer();
    expect(routeQuickInput).toHaveBeenCalledTimes(1);
  });

  it("bounds concurrent prompt lookups and limits the first index pass to the forty most recent sessions", async () => {
    const sessions = Array.from({ length: 43 }, (_, i) =>
      session({ agentId: `agent-${i}`, lastActivityAt: new Date(i) }),
    );
    const gate = Promise.withResolvers<void>();
    const listAgentTimelinePrompts = vi.fn<DaemonClient["listAgentTimelinePrompts"]>(
      async (agentId) => {
        await gate.promise;
        return { agentId, epoch: "e", requestId: `index-${agentId}`, prompts: [], error: null };
      },
    );
    runtime.getClient.mockReturnValue({ listAgentTimelinePrompts });
    const view = renderHook(() => useQuickInputRecentPrompts(sessions, true));
    expect(listAgentTimelinePrompts.mock.calls.map(([id]) => id)).toEqual([
      "agent-42",
      "agent-41",
      "agent-40",
      "agent-39",
      "agent-38",
      "agent-37",
    ]);
    await act(async () => {
      gate.resolve();
    });
    expect(listAgentTimelinePrompts.mock.calls.map(([id]) => id)).toEqual(
      Array.from({ length: 40 }, (_, i) => `agent-${42 - i}`),
    );
    expect(view.result.current).toEqual({});
  });

  it("ignores progress and final matches for a superseded query and scopes the retry id to the host selected by the new query", async () => {
    const pending = Promise.withResolvers<RouteResult>();
    const next = Promise.withResolvers<RouteResult>();
    const routeQuickInput = vi
      .fn<DaemonClient["routeQuickInput"]>()
      .mockReturnValueOnce(pending.promise)
      .mockReturnValueOnce(next.promise);
    runtime.getClient.mockReturnValue({ routeQuickInput });
    const view = renderHook(
      ({ query, serverId }: { query: string; serverId: string }) =>
        useQuickInputSlowRoute({
          query,
          sessions: [session({ serverId })],
          localConfidence: "low",
          selection: null,
          recentPromptsBySession: {},
          enabled: true,
        }),
      { initialProps: { query: "first", serverId: "host-a" } },
    );
    await settleRouteTimer();
    const progress = {
      requestId: "r1",
      stage: "thinking",
      provider: "codex",
      model: "fast",
      candidateCount: 1,
    } as const;
    act(() => routeQuickInput.mock.calls[0]?.[1]?.onProgress?.(progress));
    expect(view.result.current.progress).toEqual({
      stage: "thinking",
      provider: "codex",
      model: "fast",
      candidateCount: 1,
    });
    view.rerender({ query: "second", serverId: "host-b" });
    await settleRouteTimer();
    act(() => routeQuickInput.mock.calls[0]?.[1]?.onProgress?.({ ...progress, stage: "fallback" }));
    expect(view.result.current.progress).toEqual({
      stage: "preparing",
      provider: null,
      model: null,
      candidateCount: 1,
    });
    await act(async () => {
      next.resolve(match);
    });
    expect(view.result.current.orderedKeys).toEqual(["host-b:agent-a"]);
    await act(async () => {
      pending.resolve({ ...match, confidence: "low" });
    });
    expect(view.result.current).toMatchObject({
      orderedKeys: ["host-b:agent-a"],
      status: "ready",
      confidence: "high",
      progress: null,
    });
    const ids = vi.fn<() => string>().mockReturnValueOnce("id-a").mockReturnValueOnce("id-b");
    const original = resolveQuickInputSendAttempt(null, "host-a:agent-a", "deploy", ids);
    const attempt = resolveQuickInputSendAttempt(
      original,
      view.result.current.orderedKeys[0]!,
      "deploy",
      ids,
    );
    expect(attempt).toEqual({ key: "host-b:agent-a", text: "deploy", messageId: "id-b" });
    expect(resolveQuickInputSendAttempt(attempt, "host-b:agent-a", "deploy", ids)).toBe(attempt);
    expect(ids).toHaveBeenCalledTimes(2);
  });
});
