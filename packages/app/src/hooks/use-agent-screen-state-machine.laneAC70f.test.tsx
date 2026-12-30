/** @vitest-environment jsdom */

import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  useAgentScreenStateMachine,
  type AgentScreenAgent,
  type AgentScreenMachineInput,
  type AgentScreenViewState,
} from "./use-agent-screen-state-machine";

type ReadyState = Extract<AgentScreenViewState, { tag: "ready" }>;

function createAgent(id: string, status: AgentScreenAgent["status"] = "running"): AgentScreenAgent {
  return {
    serverId: "offline-server",
    id,
    status,
    cwd: "/offline/repo",
    workspaceId: "offline-workspace",
    currentModeId: null,
    model: null,
    thinkingOptionId: null,
    runtimeInfo: null,
  };
}

function createInput(overrides: Partial<AgentScreenMachineInput> = {}): AgentScreenMachineInput {
  return {
    agent: null,
    isArchived: false,
    missingAgentState: { kind: "idle" },
    isConnected: true,
    isArchivingCurrentAgent: false,
    isHistorySyncing: false,
    needsAuthoritativeSync: false,
    visibilityCatchUpStatus: "ready",
    visibilityCatchUpError: null,
    continuity: { kind: "none" },
    hasHydratedHistoryBefore: false,
    ...overrides,
  };
}

function renderScreen(routeKey: string, input: AgentScreenMachineInput) {
  return renderHook(
    ({
      currentRouteKey,
      currentInput,
    }: {
      currentRouteKey: string;
      currentInput: AgentScreenMachineInput;
    }) => useAgentScreenStateMachine({ routeKey: currentRouteKey, input: currentInput }),
    { initialProps: { currentRouteKey: routeKey, currentInput: input } },
  );
}

function expectReady(state: AgentScreenViewState): ReadyState {
  expect(state.tag).toBe("ready");
  if (state.tag !== "ready") {
    throw new Error("expected ready screen state");
  }
  return state;
}

describe("useAgentScreenStateMachine", () => {
  afterEach(() => {
    cleanup();
  });

  it("transitions from loading to authoritative ready and exposes connection and archive states", () => {
    const screen = renderScreen("agent-1", createInput({ needsAuthoritativeSync: true }));

    expect(screen.result.current).toEqual({ tag: "boot", reason: "loading", source: "none" });

    screen.rerender({
      currentRouteKey: "agent-1",
      currentInput: createInput({ agent: createAgent("agent-1"), hasHydratedHistoryBefore: true }),
    });

    let ready = expectReady(screen.result.current);
    expect(ready.agent.id).toBe("agent-1");
    expect(ready.source).toBe("authoritative");
    expect(ready.sync).toEqual({ status: "idle" });
    expect(ready.isArchiving).toBe(false);

    screen.rerender({
      currentRouteKey: "agent-1",
      currentInput: createInput({ agent: createAgent("agent-1"), isConnected: false }),
    });
    ready = expectReady(screen.result.current);
    expect(ready.sync).toEqual({ status: "reconnecting" });

    screen.rerender({
      currentRouteKey: "agent-1",
      currentInput: createInput({
        agent: createAgent("agent-1"),
        isArchived: true,
        isArchivingCurrentAgent: true,
      }),
    });
    ready = expectReady(screen.result.current);
    expect(ready.sync).toEqual({ status: "idle" });
    expect(ready.isArchiving).toBe(true);
  });

  it("resets route memory across page load and restores the selected agent without showing the previous agent", () => {
    const screen = renderScreen("agent-a", createInput({ agent: createAgent("agent-a") }));
    expect(expectReady(screen.result.current).agent.id).toBe("agent-a");

    screen.rerender({
      currentRouteKey: "agent-b",
      currentInput: createInput({ missingAgentState: { kind: "resolving" } }),
    });

    expect(screen.result.current).toEqual({ tag: "boot", reason: "resolving", source: "none" });

    screen.rerender({
      currentRouteKey: "agent-b",
      currentInput: createInput({ agent: createAgent("agent-b"), hasHydratedHistoryBefore: true }),
    });
    expect(expectReady(screen.result.current).agent.id).toBe("agent-b");

    screen.rerender({
      currentRouteKey: "agent-a",
      currentInput: createInput({ agent: createAgent("agent-a"), hasHydratedHistoryBefore: true }),
    });
    const restored = expectReady(screen.result.current);
    expect(restored.agent.id).toBe("agent-a");
    expect(restored.source).toBe("authoritative");
  });

  it("discards stale prior-page memory instead of rendering it while the new page is unresolved", () => {
    const screen = renderScreen("agent-old", createInput({ agent: createAgent("agent-old") }));
    expect(expectReady(screen.result.current).agent.id).toBe("agent-old");

    screen.rerender({
      currentRouteKey: "agent-new",
      currentInput: createInput({
        agent: null,
        missingAgentState: { kind: "idle" },
        needsAuthoritativeSync: true,
        isHistorySyncing: true,
      }),
    });

    expect(screen.result.current).toEqual({ tag: "boot", reason: "loading", source: "none" });
  });

  it("shows the initial load failure, then exposes retrying and returns ready after recovery", () => {
    const screen = renderScreen(
      "agent-1",
      createInput({
        agent: createAgent("agent-1"),
        visibilityCatchUpStatus: "error",
        visibilityCatchUpError: "timeline unavailable",
      }),
    );

    expect(screen.result.current).toEqual({ tag: "error", message: "timeline unavailable" });

    screen.rerender({
      currentRouteKey: "agent-1",
      currentInput: createInput({
        agent: createAgent("agent-1"),
        visibilityCatchUpStatus: "retrying",
      }),
    });
    let ready = expectReady(screen.result.current);
    expect(ready.agent.id).toBe("agent-1");
    expect(ready.sync).toEqual({ status: "sync_error", isRetrying: true });

    screen.rerender({
      currentRouteKey: "agent-1",
      currentInput: createInput({
        agent: createAgent("agent-1"),
        hasHydratedHistoryBefore: true,
      }),
    });
    ready = expectReady(screen.result.current);
    expect(ready.sync).toEqual({ status: "idle" });
  });

  it("keeps a stale ready screen during a transient agent lookup failure after first paint", () => {
    const screen = renderScreen("agent-1", createInput({ agent: createAgent("agent-1") }));
    expect(expectReady(screen.result.current).agent.id).toBe("agent-1");

    screen.rerender({
      currentRouteKey: "agent-1",
      currentInput: createInput({
        missingAgentState: { kind: "error", message: "agent lookup failed" },
        visibilityCatchUpStatus: "error",
        visibilityCatchUpError: "catch-up failed",
      }),
    });

    const stale = expectReady(screen.result.current);
    expect(stale.source).toBe("stale");
    expect(stale.agent.id).toBe("agent-1");
    expect(stale.sync).toEqual({ status: "sync_error", isRetrying: false });
  });

  it("does not leak screen memory after destroy and a fresh mount starts from boot", () => {
    const first = renderScreen("agent-1", createInput({ agent: createAgent("agent-1") }));
    expect(expectReady(first.result.current).agent.id).toBe("agent-1");
    first.unmount();

    const fresh = renderScreen("agent-1", createInput());
    expect(fresh.result.current).toEqual({ tag: "boot", reason: "loading", source: "none" });
  });
});
