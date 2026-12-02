import type {
  DreamEvolutionNode,
  DreamEvolutionSnapshot,
} from "@getpaseo/protocol/dream-evolution";

export type DreamEvolutionTone = "accent" | "success" | "warning" | "danger" | "muted";

export interface DreamEvolutionGraphNode {
  id: string;
  node: DreamEvolutionNode;
  x: number;
  y: number;
  width: number;
  height: number;
  selected: boolean;
  dimmed: boolean;
  tone: DreamEvolutionTone;
  summaryLines: string[];
}

export interface DreamEvolutionGraphEdge {
  id: string;
  from: string;
  to: string;
  path: string;
  label: string;
  kind: string;
  dimmed: boolean;
}

export interface DreamEvolutionGraph {
  nodes: DreamEvolutionGraphNode[];
  edges: DreamEvolutionGraphEdge[];
  contentSize: { width: number; height: number };
  branches: Array<{ id: string; y: number; height: number }>;
}

export interface DreamEvolutionGraphOptions {
  selectedNodeId?: string | null;
  branchId?: string | null;
  decision?: string | null;
}

const NODE_WIDTH = 226;
const NODE_HEIGHT = 150;
const COLUMN_GAP = 78;
const LANE_GAP = 232;
const LEFT_PADDING = 92;
const TOP_PADDING = 104;
const RIGHT_PADDING = 120;
const BOTTOM_PADDING = 96;
const MIN_CONTENT_WIDTH = 980;
const MIN_CONTENT_HEIGHT = 560;
const MAX_COLUMNS = 6;
const BRANCH_GAP = 96;

const DECISION_LABELS: Record<string, string> = {
  continue: "dreamEvolution.decision.continue",
  switch_direction: "dreamEvolution.decision.switchDirection",
  stop_subdirection: "dreamEvolution.decision.stopSubdirection",
  restart: "dreamEvolution.decision.restart",
  deliver: "dreamEvolution.decision.deliver",
  request_human: "dreamEvolution.decision.requestHuman",
};

const DECISION_TONES: Record<string, DreamEvolutionTone> = {
  continue: "accent",
  switch_direction: "warning",
  stop_subdirection: "warning",
  restart: "warning",
  deliver: "success",
  request_human: "warning",
};

export function decisionLabelKey(decision: string): string | null {
  return DECISION_LABELS[decision] ?? null;
}

export function decisionTone(decision: string): DreamEvolutionTone {
  return DECISION_TONES[decision] ?? "muted";
}

function characterUnits(character: string): number {
  return /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/u.test(character) ? 2 : 1;
}

export function splitSvgLines(value: string, maxUnits: number, maxLines: number): string[] {
  let remaining = value.replace(/\s+/g, " ").trim();
  if (!remaining || maxUnits <= 0 || maxLines <= 0) return [];

  const lines: string[] = [];
  while (remaining && lines.length < maxLines) {
    let units = 0;
    let cut = remaining.length;
    let lastSpace = -1;
    for (let index = 0; index < remaining.length; index += 1) {
      const character = remaining[index]!;
      if (character === " ") lastSpace = index;
      const nextUnits = character === " " ? 1 : characterUnits(character);
      if (units + nextUnits <= maxUnits) {
        units += nextUnits;
        continue;
      }
      if (character === " ") cut = index;
      else cut = lastSpace >= 0 ? lastSpace : index;
      break;
    }
    const line = remaining.slice(0, cut).trimEnd();
    if (line) lines.push(line);
    if (cut >= remaining.length) break;
    remaining = remaining.slice(cut).trimStart();
  }
  return lines;
}

function compareNodes(left: DreamEvolutionNode, right: DreamEvolutionNode): number {
  return (
    left.round - right.round ||
    left.occurred_at.localeCompare(right.occurred_at) ||
    left.node_id.localeCompare(right.node_id)
  );
}

function collectNodes(snapshot: DreamEvolutionSnapshot): DreamEvolutionNode[] {
  const byId = new Map<string, DreamEvolutionNode>();
  for (const node of [...snapshot.context_nodes, ...snapshot.nodes]) {
    byId.set(node.node_id, node);
  }
  return [...byId.values()].sort(compareNodes);
}

export function buildDreamEvolutionGraph(
  snapshot: DreamEvolutionSnapshot,
  options: DreamEvolutionGraphOptions = {},
): DreamEvolutionGraph {
  const ordered = collectNodes(snapshot);
  const nodesByBranch = new Map<string, DreamEvolutionNode[]>();
  for (const node of ordered) {
    const branch = nodesByBranch.get(node.branch_id) ?? [];
    branch.push(node);
    nodesByBranch.set(node.branch_id, branch);
  }

  const branchLayouts = new Map<
    string,
    { top: number; height: number; columns: number; rows: number }
  >();
  let nextBranchTop = TOP_PADDING;
  let maxColumns = 1;
  for (const [branchId, branchNodes] of nodesByBranch) {
    const columns = Math.min(MAX_COLUMNS, Math.max(1, branchNodes.length));
    const rows = Math.max(1, Math.ceil(branchNodes.length / columns));
    const height = rows * LANE_GAP + 20;
    branchLayouts.set(branchId, { top: nextBranchTop, height, columns, rows });
    nextBranchTop += height + BRANCH_GAP;
    maxColumns = Math.max(maxColumns, columns);
  }

  const nodePositions = new Map<string, { x: number; y: number }>();
  for (const [branchId, branchNodes] of nodesByBranch) {
    const layout = branchLayouts.get(branchId);
    if (!layout) continue;
    for (let index = 0; index < branchNodes.length; index += 1) {
      const row = Math.floor(index / layout.columns);
      const column = index % layout.columns;
      nodePositions.set(branchNodes[index]!.node_id, {
        x: LEFT_PADDING + column * (NODE_WIDTH + COLUMN_GAP),
        y: layout.top + row * LANE_GAP,
      });
    }
  }

  const nodes = ordered.map((node): DreamEvolutionGraphNode => {
    const position = nodePositions.get(node.node_id) ?? { x: LEFT_PADDING, y: TOP_PADDING };
    const filterMismatch =
      (Boolean(options.branchId) && node.branch_id !== options.branchId) ||
      (Boolean(options.decision) && node.decision !== options.decision);
    return {
      id: node.node_id,
      node,
      x: position.x,
      y: position.y,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      selected: node.node_id === options.selectedNodeId,
      dimmed: node.is_context === true || filterMismatch,
      tone: decisionTone(node.decision),
      summaryLines: splitSvgLines(node.summary, 22, 3),
    };
  });
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const edges = snapshot.edges.flatMap((edge): DreamEvolutionGraphEdge[] => {
    const from = nodesById.get(edge.from_node_id);
    const to = nodesById.get(edge.to_node_id);
    if (!from || !to) return [];
    const fromX = from.x + from.width / 2;
    const fromY = from.y + from.height / 2;
    const toX = to.x + to.width / 2;
    const toY = to.y + to.height / 2;
    const horizontal = Math.abs(fromY - toY) < 16;
    let startX = fromX;
    let endX = toX;
    let startY = fromY;
    let endY = toY;
    let path: string;
    if (horizontal) {
      const movesRight = toX >= fromX;
      const curve = Math.max(54, Math.abs(toX - fromX) / 2);
      startX = movesRight ? from.x + from.width : from.x;
      endX = movesRight ? to.x : to.x + to.width;
      path = `M ${startX} ${startY} C ${startX + (movesRight ? curve : -curve)} ${startY}, ${endX + (movesRight ? -curve : curve)} ${endY}, ${endX} ${endY}`;
    } else {
      const movesDown = toY >= fromY;
      const curve = Math.max(72, Math.abs(toY - fromY) / 2);
      startY = fromY;
      endY = movesDown ? to.y : to.y + to.height;
      path = `M ${startX} ${startY} C ${startX} ${startY + (movesDown ? curve : -curve)}, ${endX} ${endY + (movesDown ? -curve : curve)}, ${endX} ${endY}`;
    }
    return [
      {
        id: `${edge.from_node_id}->${edge.to_node_id}`,
        from: edge.from_node_id,
        to: edge.to_node_id,
        path,
        label: edge.label,
        kind: edge.kind,
        dimmed: from.dimmed || to.dimmed,
      },
    ];
  });

  const contentWidth =
    LEFT_PADDING + maxColumns * (NODE_WIDTH + COLUMN_GAP) - COLUMN_GAP + RIGHT_PADDING;
  const contentHeight = Math.max(MIN_CONTENT_HEIGHT, nextBranchTop - BRANCH_GAP + BOTTOM_PADDING);

  return {
    nodes,
    edges,
    contentSize: {
      width: Math.max(MIN_CONTENT_WIDTH, contentWidth),
      height: contentHeight,
    },
    branches: [...branchLayouts.entries()].map(([id, layout]) => ({
      id,
      y: layout.top - 44,
      height: layout.height,
    })),
  };
}
