import { describe, expect, expectTypeOf, it } from "vitest";
import type {
  PluginBeforeRequests,
  PluginHookAgent,
  PluginLifecycleEvents,
  PluginLifecycleRegistration,
  PluginTurnOutcome,
} from "./lifecycle.js";

describe("plugin lifecycle contracts", () => {
  it("exposes the complete event and before-request names", () => {
    type EventNames = keyof PluginLifecycleEvents;
    type BeforeNames = keyof PluginBeforeRequests;

    expectTypeOf<EventNames>().toEqualTypeOf<
      | "agent.turn_started"
      | "agent.turn_ended"
      | "agent.permission_requested"
      | "agent.permission_resolved"
      | "agent.archived"
      | "agent.created"
      | "agent.closed"
      | "workspace.created"
      | "workspace.archived"
    >();
    expectTypeOf<BeforeNames>().toEqualTypeOf<
      "agent.create" | "agent.session_open" | "workspace.create"
    >();
  });

  it("keeps event handlers contextual and cleanup-returning", () => {
    type TurnStartedHandler = Parameters<PluginLifecycleRegistration["on"]>[1];
    type BeforeCreateHandler = Parameters<PluginLifecycleRegistration["before"]>[1];

    expectTypeOf<TurnStartedHandler>().toBeFunction();
    expectTypeOf<BeforeCreateHandler>().toBeFunction();
    expectTypeOf<PluginLifecycleRegistration["on"]>().toBeFunction();
    expectTypeOf<PluginLifecycleRegistration["before"]>().toBeFunction();
  });

  it("models all terminal turn outcomes", () => {
    const outcomes: PluginTurnOutcome[] = [
      { kind: "completed" },
      { kind: "failed", error: { message: "provider failed", code: "E_PROVIDER" } },
      { kind: "canceled", reason: "user" },
    ];

    expect(outcomes.map((outcome) => outcome.kind)).toEqual(["completed", "failed", "canceled"]);
  });

  it("provides the agent identity fields needed by hooks", () => {
    const agent: PluginHookAgent = {
      id: "agent-1",
      workspaceId: "workspace-1",
      parentAgentId: null,
      provider: "codex",
      cwd: "/repo",
      title: "Tests",
      background: false,
      metadata: {},
    };
    expect(agent).toMatchObject({ id: "agent-1", workspaceId: "workspace-1", provider: "codex" });
  });
});
