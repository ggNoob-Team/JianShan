import { describe, expect, it } from "vitest";
import {
  DreamDirectionEvolutionGetRequestSchema,
  DreamDirectionEvolutionGetResponseSchema,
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
        direction: "Keep the graph readable.",
        progressId: "progress-1",
      }),
    ).toMatchObject({ direction: "Keep the graph readable.", progressId: "progress-1" });
    expect(
      SessionInboundMessageSchema.parse({
        type: "dream.evolution.fork.request",
        requestId: "request-2",
        workspaceId: "wks_1",
        agentId: "agent-1",
        direction: "Keep the graph readable.",
        progressId: "progress-1",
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

  it("accepts direction restart fork requests", () => {
    expect(
      DreamEvolutionForkRequestSchema.parse({
        type: "dream.evolution.fork.request",
        requestId: "request-direction-restart",
        workspaceId: "wks_1",
        agentId: "agent-1",
        directionNodeId: "direction-1",
        direction: "Restart from the checkpoint.",
      }),
    ).toMatchObject({
      directionNodeId: "direction-1",
      direction: "Restart from the checkpoint.",
    });
    expect(
      SessionInboundMessageSchema.parse({
        type: "dream.evolution.fork.request",
        requestId: "request-direction-restart",
        workspaceId: "wks_1",
        agentId: "agent-1",
        directionNodeId: "direction-1",
        direction: "Restart from the checkpoint.",
      }).type,
    ).toBe("dream.evolution.fork.request");
  });

  it("keeps normalized restart metadata in fork responses", () => {
    const parsed = DreamEvolutionForkResponseSchema.parse({
      type: "dream.evolution.fork.response",
      payload: {
        requestId: "request-2",
        fork: {
          source_node_id: "direction-1",
          branch_id: "branch-2",
          old_agent_id: "agent-run",
          new_agent_id: "agent-run",
          agent_id: "agent-run",
          agent_reused: true,
          status: "running",
        },
        error: null,
      },
    });

    expect(parsed.payload.fork?.agent_id).toBe("agent-run");
    expect(parsed.payload.fork?.agent_reused).toBe(true);
  });

  it("accepts legacy node fork requests for daemons without progress fork support", () => {
    expect(
      DreamEvolutionForkRequestSchema.parse({
        type: "dream.evolution.fork.request",
        requestId: "request-legacy",
        workspaceId: "wks_1",
        agentId: "agent-1",
        nodeId: "node-1",
      }),
    ).toMatchObject({ nodeId: "node-1" });
  });

  it("rejects mixed or incomplete fork requests", () => {
    expect(() =>
      DreamEvolutionForkRequestSchema.parse({
        type: "dream.evolution.fork.request",
        requestId: "request-mixed",
        workspaceId: "wks_1",
        agentId: "agent-1",
        direction: "Keep the graph readable.",
        directionNodeId: "direction-1",
        progressId: "progress-1",
        nodeId: "node-1",
      }),
    ).toThrow();
    expect(() =>
      DreamEvolutionForkRequestSchema.parse({
        type: "dream.evolution.fork.request",
        requestId: "request-missing",
        workspaceId: "wks_1",
        agentId: "agent-1",
        direction: "Keep the graph readable.",
      }),
    ).toThrow();
    expect(() =>
      SessionInboundMessageSchema.parse({
        type: "dream.evolution.fork.request",
        requestId: "request-missing",
        workspaceId: "wks_1",
        agentId: "agent-1",
        progressId: "progress-1",
      }),
    ).toThrow();
    expect(() =>
      DreamEvolutionForkRequestSchema.parse({
        type: "dream.evolution.fork.request",
        requestId: "request-direction-without-text",
        workspaceId: "wks_1",
        agentId: "agent-1",
        directionNodeId: "direction-1",
      }),
    ).toThrow();
  });

  it("accepts direction branch snapshots and their progress nodes", () => {
    const directionSnapshot = {
      mode: "semantic",
      granularity: "direction_branch",
      task: snapshot.task,
      nodes: [
        {
          node_id: "direction-1",
          parent_node_id: "",
          branch_id: "branch-1",
          semantic_type: "goal",
          type_label: "Goal",
          title: "Direction 1",
          statement: "The current direction",
          rationale: "The original goal",
          status: "challenged",
          confidence: 0.85,
          session_refs: ["run-1"],
          source_record_ids: ["record-1"],
          evidence: ["evidence"],
          next_action: "Continue",
          source: "inferred",
          node_unit: "direction_branch",
          direction: "The current direction",
          direction_source: "system",
          first_round: 1,
          last_round: 2,
          round_count: 2,
          run_count: 1,
          evidence_count: 1,
          last_decision: "continue",
          forkable: true,
          fork_node_id: "round-1",
          fork_progress_id: "record-1",
          fork_origin_node_id: "origin-direction",
          fork_origin_progress_id: "origin-record",
          progress_nodes: [
            {
              record_id: "record-1",
              round_id: "round-1",
              round: 1,
              phase: "judged",
              source: "judge",
              summary: "Round one",
              direction: "The current direction",
              goal_gap: "One step",
              progress: "improved",
              decision: "continue",
              evidence: ["evidence"],
              next_action: "Continue",
              blocked_reason: "",
              run_id: "run-1",
              occurred_at: "2026-12-01T08:00:00.000Z",
              direction_node_id: "direction-1",
              forkable: true,
              fork_error: "",
            },
          ],
          events: [],
          revision: 1,
          created_at: "2026-12-01T08:00:00.000Z",
          updated_at: "2026-12-01T08:00:01.000Z",
        },
      ],
      context_nodes: [],
      edges: [],
      pagination: {
        page: 0,
        page_size: 20,
        total_nodes: 1,
        total_pages: 1,
        start: 0,
        end: 1,
        has_older: false,
        has_newer: false,
      },
      summary: {
        node_count: 1,
        curated_count: 0,
        inferred_count: 1,
        by_type: { goal: 1 },
        by_status: { challenged: 1 },
      },
      curator: {
        agent_id: "",
        last_error: "",
        last_curated_at: null,
        direction_mode_started_at: "2026-12-01T08:00:00.000Z",
      },
      history_policy: "inferred_backfill",
      history_note: "Direction branches are inferred from real rounds.",
      generated_at: "2026-12-01T08:00:02.000Z",
    };
    expect(
      DreamDirectionEvolutionGetResponseSchema.parse({
        type: "dream.direction.evolution.get.response",
        payload: { requestId: "request-3", snapshot: directionSnapshot, error: null },
      }).payload.snapshot?.nodes[0]?.progress_nodes[0]?.record_id,
    ).toBe("record-1");
    expect(
      DreamDirectionEvolutionGetResponseSchema.parse({
        type: "dream.direction.evolution.get.response",
        payload: { requestId: "request-3", snapshot: directionSnapshot, error: null },
      }).payload.snapshot?.nodes[0]?.progress_nodes[0],
    ).toMatchObject({ forkable: true, direction_node_id: "direction-1" });
    expect(
      DreamDirectionEvolutionGetRequestSchema.parse({
        type: "dream.direction.evolution.get.request",
        requestId: "request-3",
        workspaceId: "wks_1",
        agentId: "agent-1",
        includeInferred: false,
        page: 0,
        pageSize: 20,
      }).type,
    ).toBe("dream.direction.evolution.get.request");
  });
});
