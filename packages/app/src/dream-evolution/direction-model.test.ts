import { describe, expect, it } from "vitest";
import type { DreamDirectionSnapshot } from "@getpaseo/protocol/dream-evolution";
import { buildDreamDirectionGraph, mergeDreamDirectionSnapshots } from "./direction-model";

const task = {
  id: "DREAM-1",
  title: "Task",
  goal: "Goal",
  direction: "Direction",
  status: "ready",
  current_round: 2,
  updated_at: "2026-12-01T00:00:00.000Z",
};

function activity(
  recordId: string,
  round: number,
): DreamDirectionSnapshot["nodes"][number]["progress_nodes"][number] {
  return {
    record_id: recordId,
    round_id: `round-${round}`,
    round,
    phase: "judged",
    source: "judge",
    summary: `Round ${round}`,
    direction: "Direction",
    goal_gap: "Gap",
    progress: "improved",
    decision: "continue",
    evidence: [],
    next_action: "Continue",
    blocked_reason: "",
    run_id: `run-${round}`,
    occurred_at: "2026-12-01T00:00:00.000Z",
  };
}

function directionNode(
  id: string,
  parent: string,
  progress: DreamDirectionSnapshot["nodes"][number]["progress_nodes"],
) {
  return {
    node_id: id,
    parent_node_id: parent,
    branch_id: `branch-${id}`,
    semantic_type: "correction",
    type_label: "修正",
    title: id,
    statement: `Direction ${id}`,
    rationale: "Reason",
    status: "active",
    confidence: 0.8,
    session_refs: [],
    source_record_ids: progress.map((item) => item.record_id),
    evidence: [],
    next_action: "Continue",
    source: "inferred",
    node_unit: "direction_branch",
    direction: `Direction ${id}`,
    direction_source: "human",
    first_round: progress[0]?.round ?? null,
    last_round: progress.at(-1)?.round ?? null,
    round_count: progress.length,
    run_count: progress.length,
    evidence_count: 0,
    last_decision: "continue",
    progress_nodes: progress,
    events: [],
    revision: 1,
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    forkable: false,
    fork_error: "",
  };
}

const snapshot: DreamDirectionSnapshot = {
  mode: "semantic",
  granularity: "direction_branch",
  task,
  nodes: [
    directionNode("child", "root", [activity("r3", 3), activity("r4", 4)]),
    directionNode("root", "", [activity("r1", 1), activity("r2", 2)]),
  ],
  context_nodes: [],
  edges: [{ from_node_id: "root", to_node_id: "child", relation: "branches_from" }],
  pagination: {
    page: 0,
    page_size: 50,
    total_nodes: 2,
    total_pages: 1,
    start: 0,
    end: 2,
    has_older: false,
    has_newer: false,
  },
  summary: {
    node_count: 2,
    curated_count: 0,
    inferred_count: 2,
    by_type: { correction: 2 },
    by_status: { active: 2 },
  },
  curator: {
    agent_id: "",
    last_error: "",
    last_curated_at: null,
    direction_mode_started_at: null,
  },
  generated_at: "2026-12-01T00:00:00.000Z",
};

describe("buildDreamDirectionGraph", () => {
  it("places the root at the bottom and children above it", () => {
    const graph = buildDreamDirectionGraph(snapshot);
    const root = graph.nodes.find((node) => node.id === "root");
    const child = graph.nodes.find((node) => node.id === "child");

    expect(root?.y).toBeGreaterThan(child?.y ?? 0);
    expect(graph.nodes.every((node) => node.progressNodes.length === 0)).toBe(true);
  });

  it("lays expanded progress nodes to the right and grows the content width", () => {
    const collapsed = buildDreamDirectionGraph(snapshot);
    const expanded = buildDreamDirectionGraph(snapshot, {
      expandedNodeIds: new Set(["root"]),
      selectedProgressId: "r2",
    });
    const root = expanded.nodes.find((node) => node.id === "root");

    expect(root?.progressNodes).toHaveLength(2);
    expect(root?.progressNodes[0]?.x).toBeGreaterThan(root?.x ?? 0);
    expect(root?.progressNodes[1]?.selected).toBe(true);
    expect(expanded.contentSize.width).toBeGreaterThan(collapsed.contentSize.width);
  });

  it("spreads sibling direction branches into separate columns", () => {
    const sibling = directionNode("sibling", "root", [activity("r5", 5)]);
    const graph = buildDreamDirectionGraph({
      ...snapshot,
      nodes: [...snapshot.nodes, sibling],
      edges: [
        { from_node_id: "root", to_node_id: "child", relation: "branches_from" },
        { from_node_id: "root", to_node_id: "sibling", relation: "branches_from" },
      ],
      pagination: { ...snapshot.pagination, total_nodes: 3, end: 3 },
    });
    const child = graph.nodes.find((node) => node.id === "child");
    const siblingNode = graph.nodes.find((node) => node.id === "sibling");

    expect(child?.y).toBe(siblingNode?.y);
    expect(child?.x).not.toBe(siblingNode?.x);
  });
});

describe("mergeDreamDirectionSnapshots", () => {
  it("combines pages and removes duplicate nodes and edges", () => {
    const second = {
      ...snapshot,
      pagination: {
        ...snapshot.pagination,
        page: 1,
        total_nodes: 3,
        start: 0,
        end: 1,
        has_older: false,
        has_newer: true,
      },
      nodes: [snapshot.nodes[0]!],
      edges: [],
    };
    const merged = mergeDreamDirectionSnapshots([snapshot, second]);

    expect(merged.nodes).toHaveLength(2);
    expect(merged.edges).toHaveLength(1);
    expect(merged.pagination).toMatchObject({
      page: 0,
      total_nodes: 3,
      total_pages: 1,
      has_older: false,
      has_newer: false,
    });
  });
});
