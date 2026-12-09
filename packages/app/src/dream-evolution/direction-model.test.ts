import { describe, expect, it } from "vitest";
import type { DreamDirectionSnapshot } from "@getpaseo/protocol/dream-evolution";
import {
  buildDreamDirectionGraph,
  mergeDreamDirectionSnapshots,
  relatedDreamDirectionNodeIds,
  type DreamDirectionGraph,
  type DreamDirectionGraphEdge,
  type DreamDirectionGraphNode,
  type DreamDirectionProgressNode,
} from "./direction-model";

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

function requireNode(graph: DreamDirectionGraph, nodeId: string): DreamDirectionGraphNode {
  const node = graph.nodes.find((item) => item.id === nodeId);
  if (!node) throw new Error(`Missing graph node: ${nodeId}`);
  return node;
}

function requireEdge(graph: DreamDirectionGraph, edgeId: string): DreamDirectionGraphEdge {
  const edge = graph.edges.find((item) => item.id === edgeId);
  if (!edge) throw new Error(`Missing graph edge: ${edgeId}`);
  return edge;
}

function requireProgress(node: DreamDirectionGraphNode, index: number): DreamDirectionProgressNode {
  const progress = node.progressNodes[index];
  if (!progress) throw new Error(`Missing progress node ${index} on ${node.id}`);
  return progress;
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

  it("places the active sibling on the right even when it started earlier", () => {
    const active = {
      ...directionNode("active-fork", "root", [activity("active-r2", 2)]),
      status: "active",
      created_at: "2026-12-01T00:01:00.000Z",
    };
    const superseded = {
      ...directionNode("superseded", "root", [activity("superseded-r3", 3)]),
      status: "superseded",
      created_at: "2026-12-01T00:02:00.000Z",
    };
    const graph = buildDreamDirectionGraph({
      ...snapshot,
      nodes: [directionNode("root", "", [activity("root-r1", 1)]), active, superseded],
      edges: [
        { from_node_id: "root", to_node_id: "active-fork", relation: "branches_from" },
        { from_node_id: "root", to_node_id: "superseded", relation: "branches_from" },
      ],
      pagination: { ...snapshot.pagination, total_nodes: 3, end: 3 },
    });
    const activeNode = graph.nodes.find((node) => node.id === "active-fork");
    const supersededNode = graph.nodes.find((node) => node.id === "superseded");

    expect(activeNode?.x).toBeGreaterThan(supersededNode?.x ?? 0);
  });

  it("places the latest sibling fork on the right when neither branch is active", () => {
    const older = {
      ...directionNode("older-fork", "root", [activity("older-r4", 4)]),
      status: "superseded",
      created_at: "2026-12-01T00:01:00.000Z",
      fork_origin_progress_id: "older-anchor",
    };
    const newer = {
      ...directionNode("newer-fork", "root", [activity("newer-r2", 2)]),
      status: "superseded",
      created_at: "2026-12-01T00:02:00.000Z",
      fork_origin_progress_id: "newer-anchor",
    };
    const graph = buildDreamDirectionGraph({
      ...snapshot,
      nodes: [directionNode("root", "", [activity("root-r1", 1)]), older, newer],
      edges: [
        { from_node_id: "root", to_node_id: "older-fork", relation: "branches_from" },
        { from_node_id: "root", to_node_id: "newer-fork", relation: "branches_from" },
      ],
      pagination: { ...snapshot.pagination, total_nodes: 3, end: 3 },
    });
    const olderNode = graph.nodes.find((node) => node.id === "older-fork");
    const newerNode = graph.nodes.find((node) => node.id === "newer-fork");

    expect(newerNode?.x).toBeGreaterThan(olderNode?.x ?? 0);
  });

  it("reserves space for expanded progress before the next sibling", () => {
    const left = directionNode("left", "root", [activity("left-r2", 2)]);
    const right = directionNode("right", "root", [activity("right-r3", 3)]);
    const graph = buildDreamDirectionGraph(
      {
        ...snapshot,
        nodes: [directionNode("root", "", [activity("root-r1", 1)]), left, right],
        edges: [
          { from_node_id: "root", to_node_id: "left", relation: "branches_from" },
          { from_node_id: "root", to_node_id: "right", relation: "branches_from" },
        ],
        pagination: { ...snapshot.pagination, total_nodes: 3, end: 3 },
      },
      { expandedNodeIds: new Set(["left"]) },
    );
    const leftNode = graph.nodes.find((node) => node.id === "left");
    const rightNode = graph.nodes.find((node) => node.id === "right");
    const progress = leftNode?.progressNodes[0];

    expect(progress).toBeDefined();
    expect(rightNode?.x).toBeGreaterThan((progress?.x ?? 0) + (progress?.width ?? 0));
  });

  it("keeps three expanded sibling directions from overlapping their rounds", () => {
    const first = directionNode("first", "root", [
      activity("first-r2", 2),
      activity("first-r3", 3),
    ]);
    const second = directionNode("second", "root", [activity("second-r4", 4)]);
    const third = directionNode("third", "root", [
      activity("third-r5", 5),
      activity("third-r6", 6),
      activity("third-r7", 7),
    ]);
    const graph = buildDreamDirectionGraph(
      {
        ...snapshot,
        nodes: [directionNode("root", "", [activity("root-r1", 1)]), first, second, third],
        edges: [
          { from_node_id: "root", to_node_id: "first", relation: "branches_from" },
          { from_node_id: "root", to_node_id: "second", relation: "branches_from" },
          { from_node_id: "root", to_node_id: "third", relation: "branches_from" },
        ],
        pagination: { ...snapshot.pagination, total_nodes: 4, end: 4 },
      },
      { expandedNodeIds: new Set(["first", "second", "third"]) },
    );
    const progressRects: Array<{ x: number; y: number; width: number; height: number }> = [];
    for (const node of graph.nodes) {
      for (const progress of node.progressNodes) {
        progressRects.push({
          x: progress.x,
          y: progress.y,
          width: progress.width,
          height: progress.height,
        });
      }
    }
    expect(progressRects).toHaveLength(5);
    for (let leftIndex = 0; leftIndex < progressRects.length; leftIndex += 1) {
      for (let rightIndex = leftIndex + 1; rightIndex < progressRects.length; rightIndex += 1) {
        const left = progressRects[leftIndex]!;
        const right = progressRects[rightIndex]!;
        const separated =
          left.x + left.width <= right.x ||
          right.x + right.width <= left.x ||
          left.y + left.height <= right.y ||
          right.y + right.height <= left.y;
        expect(separated).toBe(true);
      }
    }
  });

  it("expands left-side siblings to the left and right-side siblings to the right", () => {
    const left = directionNode("left", "root", [activity("left-r2", 2)]);
    const right = directionNode("right", "root", [activity("right-r3", 3)]);
    const graph = buildDreamDirectionGraph(
      {
        ...snapshot,
        nodes: [directionNode("root", "", [activity("root-r1", 1)]), left, right],
        edges: [
          { from_node_id: "root", to_node_id: "left", relation: "branches_from" },
          { from_node_id: "root", to_node_id: "right", relation: "branches_from" },
        ],
        pagination: { ...snapshot.pagination, total_nodes: 3, end: 3 },
      },
      { expandedNodeIds: new Set(["left", "right"]) },
    );
    const leftNode = graph.nodes.find((node) => node.id === "left");
    const rightNode = graph.nodes.find((node) => node.id === "right");
    const leftProgress = leftNode?.progressNodes[0];
    const rightProgress = rightNode?.progressNodes[0];

    expect(leftNode?.expansionSide).toBe("left");
    expect(rightNode?.expansionSide).toBe("right");
    expect((leftProgress?.x ?? 0) + (leftProgress?.width ?? 0)).toBeLessThan(leftNode?.x ?? 0);
    expect(rightProgress?.x).toBeGreaterThan((rightNode?.x ?? 0) + (rightNode?.width ?? 0));
  });

  it("balances expansion sides when more than three siblings are expanded", () => {
    const siblings = Array.from({ length: 5 }, (_, index) =>
      directionNode(`fork-${index + 1}`, "root", [activity(`fork-r${index + 2}`, index + 2)]),
    );
    const graph = buildDreamDirectionGraph(
      {
        ...snapshot,
        nodes: [directionNode("root", "", [activity("root-r1", 1)]), ...siblings],
        edges: siblings.map((node) => ({
          from_node_id: "root",
          to_node_id: node.node_id,
          relation: "branches_from",
        })),
        pagination: { ...snapshot.pagination, total_nodes: 6, end: 6 },
      },
      { expandedNodeIds: new Set(siblings.map((node) => node.node_id)) },
    );
    const expandedSiblings = graph.nodes.filter((node) => node.id !== "root");

    expect(expandedSiblings.filter((node) => node.expansionSide === "left")).toHaveLength(2);
    expect(expandedSiblings.filter((node) => node.expansionSide === "right")).toHaveLength(3);
  });

  it("renders expanded round cards at a compact fixed size", () => {
    const graph = buildDreamDirectionGraph(snapshot, { expandedNodeIds: new Set(["root"]) });
    const progress = graph.nodes.find((node) => node.id === "root")?.progressNodes[0];

    expect(progress).toBeDefined();
    expect(progress?.width).toBe(240);
    expect(progress?.height).toBe(88);
  });

  it("keeps a long expanded direction in a compact recent-progress grid", () => {
    const progress = Array.from({ length: 61 }, (_, index) =>
      activity(`round-${index + 1}`, index + 1),
    );
    const graph = buildDreamDirectionGraph(
      {
        ...snapshot,
        nodes: [directionNode("root", "", progress)],
        edges: [],
        pagination: { ...snapshot.pagination, total_nodes: 1, end: 1 },
      },
      { expandedNodeIds: new Set(["root"]) },
    );
    const root = graph.nodes.find((node) => node.id === "root");
    const visible = root?.progressNodes ?? [];

    expect(visible.map((item) => item.id)).toEqual(["round-60", "round-61"]);
    expect(new Set(visible.map((item) => item.x)).size).toBe(1);
    expect(root?.hiddenProgressCount).toBe(59);
    expect(root?.progressOverflow?.count).toBe(59);
    expect(graph.contentSize.width).toBeLessThan(1_700);
    expect(graph.contentSize.height).toBeLessThan(1_200);
  });

  it("routes progress edges toward the side used by each branch", () => {
    const left = directionNode("left", "root", [activity("left-r2", 2), activity("left-r3", 3)]);
    const right = directionNode("right", "root", [
      activity("right-r3", 3),
      activity("right-r4", 4),
    ]);
    const graph = buildDreamDirectionGraph(
      {
        ...snapshot,
        nodes: [directionNode("root", "", [activity("root-r1", 1)]), left, right],
        edges: [
          { from_node_id: "root", to_node_id: "left", relation: "branches_from" },
          { from_node_id: "root", to_node_id: "right", relation: "branches_from" },
        ],
        pagination: { ...snapshot.pagination, total_nodes: 3, end: 3 },
      },
      { expandedNodeIds: new Set(["left", "right"]) },
    );
    const leftProgress = requireProgress(requireNode(graph, "left"), 0);
    const rightProgress = requireProgress(requireNode(graph, "right"), 0);
    const leftEdge = requireEdge(graph, "left->left-r2");
    const leftChain = requireEdge(graph, "left-r2->left-r3");
    const rightEdge = requireEdge(graph, "right->right-r3");
    const rightChain = requireEdge(graph, "right-r3->right-r4");
    const leftOuterX = leftProgress.x + leftProgress.width;
    const rightOuterX = rightProgress.x;

    expect(leftEdge.points[0]!.x).toBeGreaterThan(leftEdge.points.at(-1)!.x);
    expect(leftChain.points[0]!.x).toBeLessThan(leftOuterX);
    expect(leftChain.points[1]!.x).toBeLessThan(leftOuterX);
    expect(leftChain.points[2]!.x).toBeLessThan(leftOuterX);
    expect(rightEdge.points.at(-1)!.x).toBeGreaterThan(rightEdge.points[0]!.x);
    expect(rightChain.points[0]!.x).toBeGreaterThan(rightOuterX);
    expect(rightChain.points[1]!.x).toBeGreaterThan(rightOuterX);
    expect(rightChain.points[2]!.x).toBeGreaterThan(rightOuterX);
  });

  it("chains visible progress from the direction to the penultimate and latest round", () => {
    const root = directionNode("root", "", [
      activity("round-1", 1),
      activity("round-2", 2),
      activity("round-3", 3),
    ]);
    const graph = buildDreamDirectionGraph(
      {
        ...snapshot,
        nodes: [root],
        edges: [],
        pagination: { ...snapshot.pagination, total_nodes: 1, end: 1 },
      },
      { expandedNodeIds: new Set(["root"]) },
    );
    const rootGraphNode = requireNode(graph, "root");
    const penultimate = requireProgress(rootGraphNode, 0);
    const latest = requireProgress(rootGraphNode, 1);
    const incomingEdge = requireEdge(graph, `root->${penultimate.id}`);
    const chainedEdge = requireEdge(graph, `${penultimate.id}->${latest.id}`);

    expect(penultimate.id).toBe("round-2");
    expect(latest.id).toBe("round-3");
    expect(incomingEdge).toMatchObject({
      from: "root",
      to: "round-2",
      kind: "progress",
    });
    expect(chainedEdge).toMatchObject({
      from: "round-2",
      to: "round-3",
      kind: "progress",
    });
    expect(graph.edges.some((edge) => edge.id === "root->round-3")).toBe(false);
    const outerX = penultimate.x + penultimate.width;

    expect(chainedEdge.points[0]!.x).toBe(outerX);
    expect(chainedEdge.points[1]!.x).toBeGreaterThan(outerX);
    expect(chainedEdge.points[2]!.x).toBeGreaterThan(outerX);
    expect(chainedEdge.points[3]!.x).toBe(outerX);
    expect(chainedEdge.points[0]!.y).toBeGreaterThan(chainedEdge.points.at(-1)!.y);
  });

  it("highlights only the focused node and its direct direction neighbors", () => {
    const graph = buildDreamDirectionGraph(snapshot);

    expect([...relatedDreamDirectionNodeIds(graph, "child")].sort()).toEqual(["child", "root"]);
  });

  it("marks only the active direction lineage as the active route", () => {
    const root = directionNode("root", "", [activity("root-r1", 1)]);
    const branch = directionNode("branch", "root", [activity("branch-r2", 2)]);
    const active = {
      ...directionNode("active", "branch", [activity("active-r3", 3)]),
      status: "active",
    };
    const abandoned = {
      ...directionNode("abandoned", "root", [activity("abandoned-r4", 4)]),
      status: "superseded",
    };
    const graph = buildDreamDirectionGraph({
      ...snapshot,
      nodes: [active, abandoned, branch, root],
      edges: [
        { from_node_id: "root", to_node_id: "branch", relation: "branches_from" },
        { from_node_id: "branch", to_node_id: "active", relation: "branches_from" },
        { from_node_id: "root", to_node_id: "abandoned", relation: "branches_from" },
      ],
      pagination: { ...snapshot.pagination, total_nodes: 4, end: 4 },
    });

    expect(
      graph.nodes
        .filter((node) => node.routeActive)
        .map((node) => node.id)
        .sort(),
    ).toEqual(["active", "branch", "root"]);
    expect(graph.edges.find((edge) => edge.id === "root->branch")?.routeActive).toBe(true);
    expect(graph.edges.find((edge) => edge.id === "root->abandoned")?.routeActive).toBe(false);
  });

  it("keeps the main direction spine aligned when progress rows expand", () => {
    const rootWithOneProgress = directionNode("root", "", [activity("root-r1", 1)]);
    const childWithThreeProgress = directionNode("child", "root", [
      activity("child-r2", 2),
      activity("child-r3", 3),
      activity("child-r4", 4),
    ]);
    const graph = buildDreamDirectionGraph(
      {
        ...snapshot,
        nodes: [rootWithOneProgress, childWithThreeProgress],
        edges: [{ from_node_id: "root", to_node_id: "child", relation: "branches_from" }],
      },
      { expandedNodeIds: new Set(["root", "child"]) },
    );
    const root = graph.nodes.find((node) => node.id === "root");
    const child = graph.nodes.find((node) => node.id === "child");
    const directionEdge = graph.edges.find((edge) => edge.kind === "direction");

    expect(root?.x).toBe(child?.x);
    expect(directionEdge?.points[0]?.x).toBe(directionEdge?.points.at(-1)?.x);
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
