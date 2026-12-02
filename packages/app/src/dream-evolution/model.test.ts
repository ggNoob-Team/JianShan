import { describe, expect, it } from "vitest";
import type { DreamEvolutionSnapshot } from "@getpaseo/protocol/dream-evolution";
import { buildDreamEvolutionGraph, decisionLabelKey, decisionTone, splitSvgLines } from "./model";

const task = {
  id: "DREAM-1",
  title: "Evolution",
  goal: "Show rounds",
  direction: "Stay aligned",
  status: "running",
  current_round: 2,
  updated_at: "2026-12-01T00:00:00Z",
};

function node(input: {
  id: string;
  parent?: string;
  branch?: string;
  round: number;
  decision?: string;
  isContext?: boolean;
}) {
  return {
    node_id: input.id,
    parent_node_id: input.parent ?? "",
    branch_id: input.branch ?? "branch-1",
    round: input.round,
    phase: "judged",
    source: "judge",
    summary: `Round ${input.round} summary`,
    direction: "direction",
    goal_gap: "gap",
    direction_aligned: true,
    progress: "progressing",
    decision: input.decision ?? "continue",
    evidence: [],
    next_action: "continue",
    blocked_reason: "",
    from_status: "judging",
    to_status: "ready",
    run_id: `run-${input.round}`,
    occurred_at: `2026-12-01T00:00:0${input.round}Z`,
    events: [],
    is_context: input.isContext,
  };
}

function snapshot(
  nodes: DreamEvolutionSnapshot["nodes"],
  edges: DreamEvolutionSnapshot["edges"] = [],
) {
  return {
    task,
    nodes,
    context_nodes: [],
    edges,
    pagination: {
      page: 0,
      page_size: 50,
      total_nodes: nodes.length,
      total_pages: 1,
      start: 1,
      end: nodes.length,
      has_older: false,
      has_newer: false,
    },
    generated_at: "2026-12-01T00:00:00Z",
  } satisfies DreamEvolutionSnapshot;
}

describe("buildDreamEvolutionGraph", () => {
  it("lays nodes left to right, splits branches into lanes, and keeps context dimmed", () => {
    const data = snapshot(
      [
        node({ id: "a", round: 1, isContext: true }),
        node({ id: "b", parent: "a", round: 2 }),
        node({ id: "c", parent: "a", round: 3, branch: "branch-2", decision: "switch_direction" }),
      ],
      [
        { from_node_id: "a", to_node_id: "b", kind: "continue", label: "Continue" },
        { from_node_id: "a", to_node_id: "c", kind: "switch_direction", label: "Switch" },
      ],
    );
    const graph = buildDreamEvolutionGraph(data, { selectedNodeId: "c" });
    expect(graph.nodes.map((item) => item.id)).toEqual(["a", "b", "c"]);
    expect(graph.nodes[1]!.x).toBeGreaterThan(graph.nodes[0]!.x);
    expect(graph.nodes[2]!.y).toBeGreaterThan(graph.nodes[1]!.y);
    expect(graph.nodes[0]!.dimmed).toBe(true);
    expect(graph.nodes[2]!.selected).toBe(true);
    expect(graph.edges[1]!.path).toContain(" C ");
  });

  it("dims nodes outside filters without removing them", () => {
    const data = snapshot([
      node({ id: "a", round: 1 }),
      node({ id: "b", round: 2, branch: "branch-2", decision: "deliver" }),
    ]);
    const graph = buildDreamEvolutionGraph(data, {
      branchId: "branch-2",
      decision: "deliver",
    });
    expect(graph.nodes).toHaveLength(2);
    expect(graph.nodes[0]!.dimmed).toBe(true);
    expect(graph.nodes[1]!.dimmed).toBe(false);
  });

  it("keeps a minimum canvas size for sparse data", () => {
    const graph = buildDreamEvolutionGraph(snapshot([node({ id: "a", round: 1 })]));
    expect(graph.contentSize.width).toBeGreaterThanOrEqual(980);
    expect(graph.contentSize.height).toBeGreaterThanOrEqual(560);
  });
});

describe("graph presentation helpers", () => {
  it("maps known decisions to translation keys and tones", () => {
    expect(decisionLabelKey("continue")).toBe("dreamEvolution.decision.continue");
    expect(decisionLabelKey("future_decision")).toBeNull();
    expect(decisionTone("deliver")).toBe("success");
    expect(decisionTone("request_human")).toBe("warning");
    expect(decisionTone("unknown")).toBe("muted");
  });

  it("splits long summaries into stable SVG lines", () => {
    expect(splitSvgLines("one two three four five six", 10, 2)).toEqual(["one two", "three four"]);
    expect(splitSvgLines("短句可以直接显示", 18, 2)).toEqual(["短句可以直接显示"]);
  });
});
