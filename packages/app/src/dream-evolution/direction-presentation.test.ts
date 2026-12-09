import { describe, expect, it } from "vitest";
import type {
  DreamDirectionActivity,
  DreamDirectionNode,
} from "@getpaseo/protocol/dream-evolution";
import {
  resolveDirectionCategory,
  resolveDirectionDisplayVerdict,
  resolveDirectionVerdict,
  resolveProgressVerdict,
} from "./direction-presentation";

const node = {
  node_id: "node-1",
  parent_node_id: "",
  branch_id: "branch-1",
  semantic_type: "correction",
  type_label: "修正",
  title: "人工分叉",
  statement: "方向",
  rationale: "原因",
  status: "active",
  confidence: 1,
  session_refs: [],
  source_record_ids: [],
  evidence: [],
  next_action: "",
  source: "inferred",
  node_unit: "direction_branch",
  direction: "方向",
  direction_source: "human",
  first_round: 1,
  last_round: 1,
  round_count: 1,
  run_count: 1,
  evidence_count: 0,
  last_decision: "continue",
  progress_nodes: [],
  events: [],
  revision: 1,
  created_at: "2026-12-01T00:00:00.000Z",
  updated_at: "2026-12-01T00:00:00.000Z",
} satisfies DreamDirectionNode;

const activity = {
  record_id: "record-1",
  round_id: "round-1",
  round: 1,
  phase: "judged",
  source: "judge",
  summary: "summary",
  direction: "方向",
  goal_gap: "",
  progress: "improved",
  decision: "continue",
  evidence: [],
  next_action: "",
  blocked_reason: "",
  run_id: "run-1",
  occurred_at: "2026-12-01T00:00:00.000Z",
} satisfies DreamDirectionActivity;

describe("direction presentation", () => {
  it("shows human forks as approved and human clarification as rejected", () => {
    expect(resolveDirectionCategory(node)).toBe("fork");
    expect(resolveDirectionVerdict(node)).toBe("approved");
    expect(
      resolveDirectionVerdict({
        ...node,
        title: "人工澄清",
        status: "challenged",
        last_decision: "request_human",
        fork_origin_progress_id: "",
      }),
    ).toBe("rejected");
  });

  it("uses green only for nodes on the active route", () => {
    expect(resolveDirectionDisplayVerdict(true)).toBe("approved");
    expect(resolveDirectionDisplayVerdict(false)).toBe("rejected");
  });

  it("maps rejected and successful progress decisions", () => {
    expect(resolveProgressVerdict(activity)).toBe("approved");
    expect(resolveProgressVerdict({ ...activity, progress: "regressed" })).toBe("rejected");
    expect(resolveProgressVerdict({ ...activity, decision: "request_human" })).toBe("blocked");
  });
});
