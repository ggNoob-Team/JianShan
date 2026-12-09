import type {
  DreamDirectionActivity,
  DreamDirectionNode,
  DreamDirectionSnapshot,
} from "@getpaseo/protocol/dream-evolution";
import { splitSvgLines } from "@/dream-evolution/model";

export type DreamDirectionTone = "accent" | "success" | "warning" | "danger" | "muted";
export type DreamDirectionExpansionSide = "left" | "right";

export interface DreamDirectionGraphPoint {
  x: number;
  y: number;
}

export interface DreamDirectionProgressNode {
  id: string;
  event: DreamDirectionActivity;
  x: number;
  y: number;
  width: number;
  height: number;
  selected: boolean;
  summaryLines: string[];
}

export interface DreamDirectionProgressOverflow {
  x: number;
  y: number;
  width: number;
  height: number;
  count: number;
}

export interface DreamDirectionGraphNode {
  id: string;
  node: DreamDirectionNode;
  x: number;
  y: number;
  width: number;
  height: number;
  selected: boolean;
  expanded: boolean;
  expansionSide: DreamDirectionExpansionSide;
  dimmed: boolean;
  routeActive: boolean;
  tone: DreamDirectionTone;
  summaryLines: string[];
  progressNodes: DreamDirectionProgressNode[];
  hiddenProgressCount: number;
  progressOverflow: DreamDirectionProgressOverflow | null;
}

export interface DreamDirectionGraphEdge {
  id: string;
  from: string;
  to: string;
  path: string;
  points: readonly DreamDirectionGraphPoint[];
  kind: "direction" | "progress";
  dimmed: boolean;
  routeActive: boolean;
}

export interface DreamDirectionGraph {
  nodes: DreamDirectionGraphNode[];
  edges: DreamDirectionGraphEdge[];
  contentSize: { width: number; height: number };
}

export interface DreamDirectionGraphOptions {
  selectedNodeId?: string | null;
  selectedProgressId?: string | null;
  expandedNodeIds?: ReadonlySet<string>;
}

export function relatedDreamDirectionNodeIds(
  graph: DreamDirectionGraph,
  focusNodeId: string,
): ReadonlySet<string> {
  const related = new Set<string>([focusNodeId]);
  for (const edge of graph.edges) {
    if (edge.kind !== "direction") continue;
    if (edge.from !== focusNodeId && edge.to !== focusNodeId) continue;
    related.add(edge.from);
    related.add(edge.to);
  }
  return related;
}

export function mergeDreamDirectionSnapshots(
  snapshots: readonly DreamDirectionSnapshot[],
): DreamDirectionSnapshot {
  const first = snapshots[0];
  if (!first) throw new Error("At least one direction snapshot is required");
  const nodes = new Map<string, DreamDirectionNode>();
  const contextNodes = new Map<string, DreamDirectionNode>();
  const edges = new Map<string, DreamDirectionSnapshot["edges"][number]>();
  for (const snapshot of snapshots) {
    for (const node of snapshot.nodes) nodes.set(node.node_id, node);
    for (const node of snapshot.context_nodes) contextNodes.set(node.node_id, node);
    for (const edge of snapshot.edges) {
      edges.set(`${edge.from_node_id}->${edge.to_node_id}`, edge);
    }
  }
  const totalNodes = Math.max(...snapshots.map((snapshot) => snapshot.pagination.total_nodes));
  return {
    ...first,
    nodes: [...nodes.values()],
    context_nodes: [...contextNodes.values()],
    edges: [...edges.values()],
    pagination: {
      ...first.pagination,
      page: 0,
      total_nodes: totalNodes,
      total_pages: 1,
      start: 0,
      end: totalNodes,
      has_older: false,
      has_newer: false,
    },
    summary: {
      ...first.summary,
      node_count: totalNodes,
    },
  };
}

const NODE_WIDTH = 360;
const NODE_HEIGHT = 108;
const PROGRESS_WIDTH = 240;
const PROGRESS_HEIGHT = 88;
const PROGRESS_COLUMNS = 1;
const MAX_VISIBLE_PROGRESS = 2;
const PROGRESS_GAP_X = 16;
const PROGRESS_GAP_Y = 16;
const COLUMN_GAP = 64;
const ROW_STEP = 216;
const OVERFLOW_HEIGHT = 26;
const OVERFLOW_GAP = 8;
const LEFT_PADDING = 44;
const TOP_PADDING = 44;
const RIGHT_PADDING = 72;
const BOTTOM_PADDING = 72;
const MIN_CONTENT_WIDTH = 720;
const MIN_CONTENT_HEIGHT = 500;

const STATUS_TONES: Record<string, DreamDirectionTone> = {
  active: "accent",
  verified: "success",
  supported: "success",
  challenged: "warning",
  superseded: "muted",
  contradicted: "danger",
  rejected: "danger",
  stale: "muted",
};

export function directionTone(node: DreamDirectionNode): DreamDirectionTone {
  return STATUS_TONES[node.status] ?? "muted";
}

function compareNodes(left: DreamDirectionNode, right: DreamDirectionNode): number {
  return (
    (left.first_round ?? -1) - (right.first_round ?? -1) ||
    left.created_at.localeCompare(right.created_at) ||
    left.node_id.localeCompare(right.node_id)
  );
}

function compareSiblingNodes(left: DreamDirectionNode, right: DreamDirectionNode): number {
  // Keep the active branch on the right, then order older branches first so the
  // newest branch also stays on the right.
  const activeOrder = Number(left.status === "active") - Number(right.status === "active");
  if (activeOrder !== 0) return activeOrder;
  return (
    left.created_at.localeCompare(right.created_at) ||
    left.updated_at.localeCompare(right.updated_at) ||
    left.node_id.localeCompare(right.node_id)
  );
}

function collectNodes(snapshot: DreamDirectionSnapshot): DreamDirectionNode[] {
  const byId = new Map<string, DreamDirectionNode>();
  for (const node of [...snapshot.context_nodes, ...snapshot.nodes]) byId.set(node.node_id, node);
  return [...byId.values()].sort(compareNodes);
}

export function activeDreamDirectionRouteNodeIds(
  nodes: readonly DreamDirectionNode[],
): ReadonlySet<string> {
  const activeNode = [...nodes]
    .filter((node) => node.status.trim().toLowerCase() === "active")
    .sort(
      (left, right) => left.updated_at.localeCompare(right.updated_at) || compareNodes(left, right),
    )
    .at(-1);
  if (!activeNode) return new Set();
  const byId = new Map(nodes.map((node) => [node.node_id, node]));
  const route = new Set<string>();
  let current: DreamDirectionNode | undefined = activeNode;
  while (current && !route.has(current.node_id)) {
    route.add(current.node_id);
    current = current.parent_node_id ? byId.get(current.parent_node_id) : undefined;
  }
  return route;
}

function depthMap(nodes: DreamDirectionNode[]): Map<string, number> {
  const byId = new Map(nodes.map((node) => [node.node_id, node]));
  const depths = new Map<string, number>();
  const visit = (node: DreamDirectionNode, seen: Set<string>): number => {
    const known = depths.get(node.node_id);
    if (known !== undefined) return known;
    if (seen.has(node.node_id)) return 0;
    seen.add(node.node_id);
    const parent = node.parent_node_id ? byId.get(node.parent_node_id) : undefined;
    const depth = parent ? visit(parent, seen) + 1 : 0;
    depths.set(node.node_id, depth);
    return depth;
  };
  for (const node of nodes) visit(node, new Set());
  return depths;
}

function groupNodesByDepth(
  nodes: DreamDirectionNode[],
  depths: Map<string, number>,
): Map<number, DreamDirectionNode[]> {
  const nodesByDepth = new Map<number, DreamDirectionNode[]>();
  for (const node of nodes) {
    const depth = depths.get(node.node_id) ?? 0;
    const nodesAtDepth = nodesByDepth.get(depth) ?? [];
    nodesAtDepth.push(node);
    nodesByDepth.set(depth, nodesAtDepth);
  }
  for (const nodesAtDepth of nodesByDepth.values()) nodesAtDepth.sort(compareSiblingNodes);
  return nodesByDepth;
}

function expansionSideForColumn(column: number, columnCount: number): DreamDirectionExpansionSide {
  return column < Math.floor(columnCount / 2) ? "left" : "right";
}

function visibleProgressCount(progressCount: number): number {
  return Math.min(progressCount, MAX_VISIBLE_PROGRESS);
}

function progressGridSize(progressCount: number): {
  columns: number;
  rows: number;
  width: number;
  height: number;
} {
  const visible = visibleProgressCount(progressCount);
  const columns = Math.min(PROGRESS_COLUMNS, visible);
  const rows = Math.ceil(visible / PROGRESS_COLUMNS);
  return {
    columns,
    rows,
    width: columns === 0 ? 0 : columns * PROGRESS_WIDTH + Math.max(0, columns - 1) * PROGRESS_GAP_X,
    height: rows === 0 ? 0 : rows * PROGRESS_HEIGHT + Math.max(0, rows - 1) * PROGRESS_GAP_Y,
  };
}

function progressGridSpan(progressCount: number): number {
  const grid = progressGridSize(progressCount);
  return grid.width === 0 ? 0 : COLUMN_GAP + grid.width;
}

function buildProgressLayout(input: {
  node: DreamDirectionNode;
  x: number;
  y: number;
  expansionSide: DreamDirectionExpansionSide;
  expanded: boolean;
  selectedProgressId?: string | null;
}): {
  progressNodes: DreamDirectionProgressNode[];
  hiddenProgressCount: number;
  progressOverflow: DreamDirectionProgressOverflow | null;
  right: number;
} {
  const allProgress = input.node.progress_nodes ?? [];
  const visibleProgress = input.expanded ? allProgress.slice(-MAX_VISIBLE_PROGRESS) : [];
  const grid = progressGridSize(visibleProgress.length);
  const gridX =
    input.expansionSide === "left"
      ? input.x - COLUMN_GAP - grid.width
      : input.x + NODE_WIDTH + COLUMN_GAP;
  const gridTop = input.y + (NODE_HEIGHT - grid.height) / 2;
  const progressNodes: DreamDirectionProgressNode[] = visibleProgress.map((event, index) => {
    const rowFromBottom = Math.floor(index / PROGRESS_COLUMNS);
    const column = index % PROGRESS_COLUMNS;
    const mirroredColumn = input.expansionSide === "left" ? grid.columns - 1 - column : column;
    const progressX = gridX + mirroredColumn * (PROGRESS_WIDTH + PROGRESS_GAP_X);
    const progressY =
      gridTop + grid.height - PROGRESS_HEIGHT - rowFromBottom * (PROGRESS_HEIGHT + PROGRESS_GAP_Y);
    return {
      id: event.record_id,
      event,
      x: progressX,
      y: progressY,
      width: PROGRESS_WIDTH,
      height: PROGRESS_HEIGHT,
      selected: event.record_id === input.selectedProgressId,
      summaryLines: splitSvgLines(event.summary || event.next_action, 20, 3),
    };
  });
  const hiddenProgressCount = allProgress.length - progressNodes.length;
  const progressOverflow =
    input.expanded && hiddenProgressCount > 0
      ? {
          x: gridX,
          y: gridTop + grid.height + OVERFLOW_GAP,
          width: grid.width,
          height: OVERFLOW_HEIGHT,
          count: hiddenProgressCount,
        }
      : null;
  return {
    progressNodes,
    hiddenProgressCount,
    progressOverflow,
    right: Math.max(
      input.x + NODE_WIDTH,
      ...progressNodes.map((progress) => progress.x + progress.width),
      ...(progressOverflow ? [progressOverflow.x + progressOverflow.width] : []),
    ),
  };
}

function shiftGraphNodes(graphNodes: DreamDirectionGraphNode[], shiftX: number, shiftY: number) {
  if (shiftX === 0 && shiftY === 0) return;
  for (const node of graphNodes) {
    node.x += shiftX;
    node.y += shiftY;
    for (const progress of node.progressNodes) {
      progress.x += shiftX;
      progress.y += shiftY;
    }
    if (node.progressOverflow) {
      node.progressOverflow.x += shiftX;
      node.progressOverflow.y += shiftY;
    }
  }
}

function expansionSpanForNode(node: DreamDirectionNode, expanded: ReadonlySet<string>): number {
  return expanded.has(node.node_id) ? progressGridSpan(node.progress_nodes.length) : 0;
}

function groupWidthForNodes(
  nodes: readonly DreamDirectionNode[],
  expanded: ReadonlySet<string>,
): number {
  const contentWidth = nodes.reduce(
    (width, node) => width + NODE_WIDTH + expansionSpanForNode(node, expanded),
    0,
  );
  return contentWidth + Math.max(0, nodes.length - 1) * COLUMN_GAP;
}

function buildGraphNodes(
  nodes: DreamDirectionNode[],
  depths: Map<string, number>,
  nodesByDepth: Map<number, DreamDirectionNode[]>,
  options: DreamDirectionGraphOptions,
): { nodes: DreamDirectionGraphNode[]; maxX: number } {
  const maxDepth = Math.max(0, ...depths.values());
  const expanded = options.expandedNodeIds ?? new Set<string>();
  const activeRoute = activeDreamDirectionRouteNodeIds(nodes);
  const groupWidths = new Map(
    [...nodesByDepth.entries()].map(([depth, group]) => [
      depth,
      groupWidthForNodes(group, expanded),
    ]),
  );
  const baseGroupWidths = new Map(
    [...nodesByDepth.entries()].map(([depth, group]) => [
      depth,
      group.length * NODE_WIDTH + Math.max(0, group.length - 1) * COLUMN_GAP,
    ]),
  );
  const baseCenter = LEFT_PADDING + Math.max(0, ...baseGroupWidths.values()) / 2;
  const layouts = new Map<string, { x: number; expansionSide: DreamDirectionExpansionSide }>();
  for (const [depth, group] of nodesByDepth) {
    const groupWidth = groupWidths.get(depth) ?? groupWidthForNodes(group, expanded);
    let laneStart = baseCenter - groupWidth / 2;
    for (const [column, node] of group.entries()) {
      const expansionSide = expansionSideForColumn(column, group.length);
      const span = expansionSpanForNode(node, expanded);
      const x =
        group.length === 1
          ? baseCenter - NODE_WIDTH / 2
          : laneStart + (expansionSide === "left" ? span : 0);
      layouts.set(node.node_id, { x, expansionSide });
      laneStart += NODE_WIDTH + span + COLUMN_GAP;
    }
  }
  const graphNodes: DreamDirectionGraphNode[] = [];
  let maxX = LEFT_PADDING + NODE_WIDTH;

  for (const node of nodes) {
    const depth = depths.get(node.node_id) ?? 0;
    const layout = layouts.get(node.node_id) ?? {
      x: LEFT_PADDING,
      expansionSide: "right" as const,
    };
    const { x, expansionSide } = layout;
    const y = TOP_PADDING + (maxDepth - depth) * ROW_STEP;
    const isExpanded = expanded.has(node.node_id);
    const layoutProgress = buildProgressLayout({
      node,
      x,
      y,
      expansionSide,
      expanded: isExpanded,
      selectedProgressId: options.selectedProgressId,
    });
    maxX = Math.max(maxX, layoutProgress.right);
    graphNodes.push({
      id: node.node_id,
      node,
      x,
      y,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      selected: node.node_id === options.selectedNodeId,
      expanded: isExpanded,
      expansionSide,
      dimmed: node.node_unit === "legacy_event" || node.is_context === true,
      routeActive: activeRoute.has(node.node_id),
      tone: directionTone(node),
      summaryLines: splitSvgLines(node.statement || node.direction, 22, 2),
      progressNodes: layoutProgress.progressNodes,
      hiddenProgressCount: layoutProgress.hiddenProgressCount,
      progressOverflow: layoutProgress.progressOverflow,
    });
  }
  const minX = Math.min(
    LEFT_PADDING,
    ...graphNodes.flatMap((node) => [node.x, ...node.progressNodes.map((progress) => progress.x)]),
  );
  const shift = Math.max(0, LEFT_PADDING - minX);
  const minY = Math.min(
    TOP_PADDING,
    ...graphNodes.flatMap((node) => [
      node.y,
      ...node.progressNodes.map((progress) => progress.y),
      ...(node.progressOverflow ? [node.progressOverflow.y] : []),
    ]),
  );
  const shiftY = Math.max(0, TOP_PADDING - minY);
  shiftGraphNodes(graphNodes, shift, shiftY);
  return { nodes: graphNodes, maxX: maxX + shift };
}

function buildDirectionEdges(
  snapshot: DreamDirectionSnapshot,
  graphNodes: DreamDirectionGraphNode[],
): DreamDirectionGraphEdge[] {
  const edges: DreamDirectionGraphEdge[] = [];
  const byId = new Map(graphNodes.map((node) => [node.id, node]));
  for (const edge of snapshot.edges) {
    const parent = byId.get(edge.from_node_id);
    const child = byId.get(edge.to_node_id);
    if (!parent || !child) continue;
    const startX = parent.x + parent.width / 2;
    const startY = parent.y;
    const endX = child.x + child.width / 2;
    const endY = child.y + child.height;
    const curve = Math.max(34, Math.abs(startY - endY) / 2);
    const points = [
      { x: startX, y: startY },
      { x: startX, y: startY - curve },
      { x: endX, y: endY + curve },
      { x: endX, y: endY },
    ];
    edges.push({
      id: `${edge.from_node_id}->${edge.to_node_id}`,
      from: parent.id,
      to: child.id,
      path: `M ${startX} ${startY} C ${startX} ${startY - curve}, ${endX} ${endY + curve}, ${endX} ${endY}`,
      points,
      kind: "direction",
      dimmed: parent.dimmed || child.dimmed,
      routeActive: parent.routeActive && child.routeActive,
    });
  }
  return edges;
}

function progressOuterEdgeX(
  progress: DreamDirectionProgressNode,
  side: DreamDirectionExpansionSide,
): number {
  return side === "left" ? progress.x : progress.x + progress.width;
}

function progressInnerEdgeX(
  progress: DreamDirectionProgressNode,
  side: DreamDirectionExpansionSide,
): number {
  return side === "left" ? progress.x + progress.width : progress.x;
}

function buildProgressEdges(graphNodes: DreamDirectionGraphNode[]): DreamDirectionGraphEdge[] {
  const edges: DreamDirectionGraphEdge[] = [];
  for (const node of graphNodes) {
    const direction = node.expansionSide === "left" ? -1 : 1;
    const directionStartX = node.expansionSide === "left" ? node.x : node.x + node.width;
    const directionStartY = node.y + node.height / 2;
    let previousProgress: DreamDirectionProgressNode | undefined;
    for (const progress of node.progressNodes) {
      const isChained = previousProgress !== undefined;
      const startX = previousProgress
        ? progressOuterEdgeX(previousProgress, node.expansionSide)
        : directionStartX;
      const startY = previousProgress
        ? previousProgress.y + previousProgress.height / 2
        : directionStartY;
      const endX = isChained
        ? progressOuterEdgeX(progress, node.expansionSide)
        : progressInnerEdgeX(progress, node.expansionSide);
      const endY = progress.y + progress.height / 2;
      const controlOffset = Math.max(28, Math.abs(endY - startY) * 0.35);
      const secondControlX = endX + (isChained ? 1 : -1) * controlOffset * direction;
      const points = [
        { x: startX, y: startY },
        { x: startX + controlOffset * direction, y: startY },
        { x: secondControlX, y: endY },
        { x: endX, y: endY },
      ];
      const from = previousProgress?.id ?? node.id;
      edges.push({
        id: `${from}->${progress.id}`,
        from,
        to: progress.id,
        path: `M ${startX} ${startY} C ${startX + controlOffset * direction} ${startY}, ${secondControlX} ${endY}, ${endX} ${endY}`,
        points,
        kind: "progress",
        dimmed: false,
        routeActive: node.routeActive,
      });
      previousProgress = progress;
    }
  }
  return edges;
}

export function buildDreamDirectionGraph(
  snapshot: DreamDirectionSnapshot,
  options: DreamDirectionGraphOptions = {},
): DreamDirectionGraph {
  const ordered = collectNodes(snapshot);
  const depths = depthMap(ordered);
  const nodesByDepth = groupNodesByDepth(ordered, depths);
  const { nodes: graphNodes, maxX } = buildGraphNodes(ordered, depths, nodesByDepth, options);
  const edges = [...buildDirectionEdges(snapshot, graphNodes), ...buildProgressEdges(graphNodes)];

  const maxY = Math.max(
    TOP_PADDING,
    ...graphNodes.flatMap((node) => [
      node.y + node.height,
      ...node.progressNodes.map((progress) => progress.y + progress.height),
      ...(node.progressOverflow ? [node.progressOverflow.y + node.progressOverflow.height] : []),
    ]),
  );
  const contentHeight = Math.max(MIN_CONTENT_HEIGHT, maxY + BOTTOM_PADDING);
  return {
    nodes: graphNodes,
    edges,
    contentSize: {
      width: Math.max(MIN_CONTENT_WIDTH, maxX + RIGHT_PADDING),
      height: contentHeight,
    },
  };
}
