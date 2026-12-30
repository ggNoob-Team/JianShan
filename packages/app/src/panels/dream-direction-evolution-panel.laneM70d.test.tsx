import { describe, expect, it } from "vitest";
import type { DreamDirectionSnapshot } from "@getpaseo/protocol/dream-evolution";
import {
  buildDreamDirectionGraph,
  directionTone,
  mergeDreamDirectionSnapshots,
  relatedDreamDirectionNodeIds,
} from "@/dream-evolution/direction-model";
import {
  directionStatusLabelKey,
  normalizeDirectionStatus,
  resolveDirectionCategory,
  resolveProgressVerdict,
} from "@/dream-evolution/direction-presentation";

const task = {
  id: "DREAM-LANE-M",
  title: "Direction task",
  goal: "Keep the graph useful",
  direction: "Improve recovery",
  status: "running",
  current_round: 4,
  updated_at: "2026-12-28T08:00:00.000Z",
} satisfies DreamDirectionSnapshot["task"];

function activity(recordId: string, round: number) {
  return {
    record_id: recordId,
    round_id: `round-${round}`,
    round,
    phase: "judged",
    source: "judge",
    summary: `Round ${round}`,
    direction: "Improve recovery",
    goal_gap: "Gap",
    progress: "improved",
    decision: "continue",
    evidence: [],
    next_action: "Continue",
    blocked_reason: "",
    run_id: `run-${round}`,
    occurred_at: "2026-12-28T08:00:00.000Z",
  } satisfies DreamDirectionSnapshot["nodes"][number]["progress_nodes"][number];
}

function node(
  id: string,
  parent: string,
  progress = [activity(`${id}-r1`, 1)],
  overrides: Partial<DreamDirectionSnapshot["nodes"][number]> = {},
) {
  return {
    node_id: id,
    parent_node_id: parent,
    branch_id: `branch-${id}`,
    semantic_type: "correction",
    type_label: "Correction",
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
    direction_source: "agent",
    first_round: progress[0]?.round ?? null,
    last_round: progress.at(-1)?.round ?? null,
    round_count: progress.length,
    run_count: progress.length,
    evidence_count: 0,
    last_decision: "continue",
    progress_nodes: progress,
    events: [],
    revision: 1,
    created_at: "2026-12-28T08:00:00.000Z",
    updated_at: "2026-12-28T08:00:00.000Z",
    forkable: false,
    fork_error: "",
    ...overrides,
  } satisfies DreamDirectionSnapshot["nodes"][number];
}

function snapshot(
  nodes: DreamDirectionSnapshot["nodes"],
  edges: DreamDirectionSnapshot["edges"],
  overrides: Partial<DreamDirectionSnapshot> = {},
): DreamDirectionSnapshot {
  return {
    mode: "semantic",
    granularity: "direction_branch",
    task,
    nodes,
    context_nodes: [],
    edges,
    pagination: {
      page: 0,
      page_size: 50,
      total_nodes: nodes.length,
      total_pages: 1,
      start: 0,
      end: nodes.length,
      has_older: false,
      has_newer: false,
    },
    summary: {
      node_count: nodes.length,
      curated_count: 0,
      inferred_count: nodes.length,
      by_type: { correction: nodes.length },
      by_status: { active: nodes.length },
    },
    curator: {
      agent_id: "",
      last_error: "",
      last_curated_at: null,
      direction_mode_started_at: null,
    },
    generated_at: "2026-12-28T08:00:00.000Z",
    ...overrides,
  };
}

describe("dream direction panel graph behavior", () => {
  it("keeps focus relationships local to direct direction neighbors", () => {
    const graph = buildDreamDirectionGraph(
      snapshot(
        [node("root", ""), node("child", "root"), node("grandchild", "child")],
        [
          { from_node_id: "root", to_node_id: "child", relation: "branches_from" },
          { from_node_id: "child", to_node_id: "grandchild", relation: "branches_from" },
        ],
      ),
    );

    expect([...relatedDreamDirectionNodeIds(graph, "child")].sort()).toEqual([
      "child",
      "grandchild",
      "root",
    ]);
    expect([...relatedDreamDirectionNodeIds(graph, "missing")]).toEqual(["missing"]);
  });

  it("shows an overflow marker when an expanded direction has more progress than the panel displays", () => {
    const expanded = buildDreamDirectionGraph(
      snapshot([node("root", "", [activity("r1", 1), activity("r2", 2), activity("r3", 3)])], []),
      { expandedNodeIds: new Set(["root"]), selectedProgressId: "r3" },
    );
    const root = expanded.nodes[0];

    expect(root?.progressNodes).toHaveLength(2);
    expect(root?.hiddenProgressCount).toBe(1);
    expect(root?.progressOverflow).toMatchObject({ count: 1 });
    expect(root?.progressNodes.some((progress) => progress.selected)).toBe(true);
  });

  it("merges paged snapshots with latest node values and the largest total count", () => {
    const first = snapshot(
      [node("root", ""), node("child", "root")],
      [{ from_node_id: "root", to_node_id: "child", relation: "branches_from" }],
    );
    const replacement = node("child", "root", [activity("child-r2", 2)], {
      title: "Updated child",
      revision: 2,
    });
    const second = snapshot([replacement], [], {
      pagination: { ...first.pagination, total_nodes: 5, end: 1, has_newer: true },
    });

    const merged = mergeDreamDirectionSnapshots([first, second]);

    expect(merged.nodes).toHaveLength(2);
    expect(merged.nodes.find((item) => item.node_id === "child")).toMatchObject({
      title: "Updated child",
      revision: 2,
    });
    expect(merged.pagination).toMatchObject({
      page: 0,
      total_nodes: 5,
      total_pages: 1,
      start: 0,
      end: 5,
      has_older: false,
      has_newer: false,
    });
    expect(merged.summary.node_count).toBe(5);
  });

  it("maps direction statuses and progress outcomes to stable visual categories", () => {
    expect(directionTone(node("active", ""))).toBe("accent");
    expect(directionTone(node("verified", "", [], { status: "verified" }))).toBe("success");
    expect(directionTone(node("unknown", "", [], { status: "future_status" }))).toBe("muted");
    expect(normalizeDirectionStatus("  SUPPORTED ")).toBe("supported");
    expect(directionStatusLabelKey("unsupported")).toBeNull();

    const base = activity("decision", 1);
    expect(resolveProgressVerdict({ ...base, decision: "request_human" })).toBe("blocked");
    expect(resolveProgressVerdict({ ...base, decision: "stop_subdirection" })).toBe("rejected");
    expect(resolveProgressVerdict({ ...base, progress: "unknown", decision: "continue" })).toBe(
      "approved",
    );
  });

  it("categorizes fork and system nodes before generic source labels", () => {
    expect(
      resolveDirectionCategory(
        node("fork", "", [], { fork_origin_progress_id: "progress-1", direction_source: "system" }),
      ),
    ).toBe("fork");
    expect(resolveDirectionCategory(node("human", "", [], { direction_source: "human" }))).toBe(
      "human",
    );
    expect(resolveDirectionCategory(node("system", "", [], { direction_source: "system" }))).toBe(
      "system",
    );
    expect(resolveDirectionCategory(node("other", "", [], { direction_source: "unknown" }))).toBe(
      "other",
    );
  });
});
