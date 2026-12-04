import { describe, expect, it } from "vitest";
import {
  DreamEvolutionForkRequestSchema,
  DreamEvolutionForkResponseSchema,
  DreamEvolutionGetRequestSchema,
  DreamEvolutionGetResponseSchema,
} from "./dream-evolution.js";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "./messages.js";

const snapshot = {
  task: {
    id: "DREAM-20261201000000-abcdef12",
    title: "Build the evolution graph",
    goal: "Show every recorded round.",
    direction: "Keep the graph readable.",
    status: "running",
    current_round: 42,
    updated_at: "2026-12-01T08:00:00.000000+00:00",
  },
  nodes: [
    {
      node_id: "DREAM-20261201000000-abcdef12:run:1",
      parent_node_id: "",
      branch_id: "DREAM-20261201000000-abcdef12:branch-1",
      round: 42,
      phase: "judged",
      source: "judge",
      summary: "The round made progress.",
      direction: "Keep going.",
      goal_gap: "One step remains.",
      direction_aligned: true,
      progress: "progressing",
      decision: "continue",
      evidence: ["A test passed."],
      next_action: "Run the next round.",
      blocked_reason: "",
      from_status: "judging",
      to_status: "ready",
      run_id: "run-1",
      occurred_at: "2026-12-01T08:00:00.000000+00:00",
      events: [],
      forkable: false,
      fork_anchor_status: "missing",
      fork_error: "",
      is_context: false,
    },
  ],
  context_nodes: [],
  edges: [],
  pagination: {
    page: 0,
    page_size: 50,
    total_nodes: 1,
    total_pages: 1,
    start: 1,
    end: 1,
    has_older: false,
    has_newer: false,
  },
  generated_at: "2026-12-01T08:00:01.000000+00:00",
  history_note: "Only enabled history is shown.",
  history_policy: "enabled_only",
};

describe("dream evolution protocol", () => {
  it("accepts a request scoped to an agent conversation", () => {
    expect(
      DreamEvolutionGetRequestSchema.parse({
        type: "dream.evolution.get.request",
        requestId: "request-1",
        workspaceId: "wks_1",
        agentId: "agent-1",
        includeHeartbeats: false,
        page: 0,
        pageSize: 50,
      }),
    ).toMatchObject({ agentId: "agent-1", pageSize: 50 });
  });

  it("rejects a negative page", () => {
    expect(() =>
      DreamEvolutionGetRequestSchema.parse({
        type: "dream.evolution.get.request",
        requestId: "request-1",
        workspaceId: "wks_1",
        agentId: "agent-1",
        page: -1,
      }),
    ).toThrow();
  });

  it("rejects an oversized page", () => {
    expect(() =>
      DreamEvolutionGetRequestSchema.parse({
        type: "dream.evolution.get.request",
        requestId: "request-1",
        workspaceId: "wks_1",
        agentId: "agent-1",
        pageSize: 500,
      }),
    ).toThrow();
  });

  it("includes the request and response in the session unions", () => {
    expect(
      SessionInboundMessageSchema.parse({
        type: "dream.evolution.get.request",
        requestId: "request-1",
        workspaceId: "wks_1",
        agentId: "agent-1",
      }).type,
    ).toBe("dream.evolution.get.request");
    expect(
      SessionOutboundMessageSchema.parse({
        type: "dream.evolution.get.response",
        payload: { requestId: "request-1", snapshot: null, error: "missing" },
      }).type,
    ).toBe("dream.evolution.get.response");
  });

  it("accepts a response containing MyAgents evolution data", () => {
    const parsed = DreamEvolutionGetResponseSchema.parse({
      type: "dream.evolution.get.response",
      payload: { requestId: "request-1", snapshot, error: null },
    });
    expect(parsed.payload.snapshot?.nodes[0]?.decision).toBe("continue");
  });

  it("accepts node fork requests and responses in the session unions", () => {
    expect(
      DreamEvolutionForkRequestSchema.parse({
        type: "dream.evolution.fork.request",
        requestId: "request-2",
        workspaceId: "wks_1",
        agentId: "agent-1",
        nodeId: "node-1",
      }),
    ).toMatchObject({ nodeId: "node-1" });
    expect(
      SessionInboundMessageSchema.parse({
        type: "dream.evolution.fork.request",
        requestId: "request-2",
        workspaceId: "wks_1",
        agentId: "agent-1",
        nodeId: "node-1",
      }).type,
    ).toBe("dream.evolution.fork.request");

    const response = DreamEvolutionForkResponseSchema.parse({
      type: "dream.evolution.fork.response",
      payload: {
        requestId: "request-2",
        fork: {
          source_node_id: "node-1",
          branch_id: "branch-2",
          old_agent_id: "agent-old",
          new_agent_id: "agent-new",
          status: "ready",
        },
        error: null,
      },
    });
    expect(response.payload.fork?.new_agent_id).toBe("agent-new");
    expect(SessionOutboundMessageSchema.parse(response).type).toBe("dream.evolution.fork.response");
  });
});
