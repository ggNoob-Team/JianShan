import type {
  DreamDirectionActivity,
  DreamDirectionNode,
  DreamDirectionSnapshot,
} from "@getpaseo/protocol/dream-evolution";
import { splitSvgLines } from "@/dream-evolution/model";

export type DreamDirectionTone = "accent" | "success" | "warning" | "danger" | "muted";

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

export interface DreamDirectionGraphNode {
  id: string;
  node: DreamDirectionNode;
  x: number;
  y: number;
  width: number;
  height: number;
  selected: boolean;
  expanded: boolean;
  dimmed: boolean;
  tone: DreamDirectionTone;
  summaryLines: string[];
  progressNodes: DreamDirectionProgressNode[];
}

export interface DreamDirectionGraphEdge {
  id: string;
  from: string;
  to: string;
  path: string;
  kind: "direction" | "progress";
  dimmed: boolean;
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

const NODE_WIDTH = 258;
const NODE_HEIGHT = 116;
const PROGRESS_WIDTH = 214;
const PROGRESS_HEIGHT = 88;
const PROGRESS_GAP = 30;
const COLUMN_GAP = 64;
const ROW_GAP = 62;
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

function collectNodes(snapshot: DreamDirectionSnapshot): DreamDirectionNode[] {
  const byId = new Map<string, DreamDirectionNode>();
  for (const node of [...snapshot.context_nodes, ...snapshot.nodes]) byId.set(node.node_id, node);
  return [...byId.values()].sort(compareNodes);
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

export function buildDreamDirectionGraph(
  snapshot: DreamDirectionSnapshot,
  options: DreamDirectionGraphOptions = {},
): DreamDirectionGraph {
  const ordered = collectNodes(snapshot);
  const depths = depthMap(ordered);
  const maxDepth = Math.max(0, ...depths.values());
  const expanded = options.expandedNodeIds ?? new Set<string>();
  const graphNodes: DreamDirectionGraphNode[] = [];
  const edges: DreamDirectionGraphEdge[] = [];
  let maxX = LEFT_PADDING + NODE_WIDTH;

  for (const node of ordered) {
    const depth = depths.get(node.node_id) ?? 0;
    const x = LEFT_PADDING;
    const y = TOP_PADDING + (maxDepth - depth) * (NODE_HEIGHT + ROW_GAP);
    const isExpanded = expanded.has(node.node_id);
    const progressNodes: DreamDirectionProgressNode[] = isExpanded
      ? (node.progress_nodes ?? []).map((event, index) => {
          const progressX = x + NODE_WIDTH + COLUMN_GAP + index * (PROGRESS_WIDTH + PROGRESS_GAP);
          maxX = Math.max(maxX, progressX + PROGRESS_WIDTH);
          return {
            id: event.record_id,
            event,
            x: progressX,
            y: y + (NODE_HEIGHT - PROGRESS_HEIGHT) / 2,
            width: PROGRESS_WIDTH,
            height: PROGRESS_HEIGHT,
            selected: event.record_id === options.selectedProgressId,
            summaryLines: splitSvgLines(event.summary || event.next_action, 18, 2),
          };
        })
      : [];
    graphNodes.push({
      id: node.node_id,
      node,
      x,
      y,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      selected: node.node_id === options.selectedNodeId,
      expanded: isExpanded,
      dimmed: node.node_unit === "legacy_event" || node.is_context === true,
      tone: directionTone(node),
      summaryLines: splitSvgLines(node.statement || node.direction, 22, 2),
      progressNodes,
    });
    maxX = Math.max(maxX, x + NODE_WIDTH);
  }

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
    edges.push({
      id: `${edge.from_node_id}->${edge.to_node_id}`,
      from: parent.id,
      to: child.id,
      path: `M ${startX} ${startY} C ${startX} ${startY - curve}, ${endX} ${endY + curve}, ${endX} ${endY}`,
      kind: "direction",
      dimmed: parent.dimmed || child.dimmed,
    });
  }

  for (const node of graphNodes) {
    const anchorY = node.y + node.height / 2;
    for (const [index, progress] of node.progressNodes.entries()) {
      const previous = node.progressNodes[index - 1];
      const startX = previous ? previous.x + previous.width : node.x + node.width;
      const startY = previous ? previous.y + previous.height / 2 : anchorY;
      const endX = progress.x;
      const endY = progress.y + progress.height / 2;
      edges.push({
        id: `${node.id}->${progress.id}`,
        from: node.id,
        to: progress.id,
        path:
          index === 0
            ? `M ${startX} ${startY} C ${startX + 28} ${startY}, ${endX - 28} ${endY}, ${endX} ${endY}`
            : `M ${startX} ${startY} L ${endX} ${endY}`,
        kind: "progress",
        dimmed: false,
      });
    }
  }

  const contentHeight = Math.max(
    MIN_CONTENT_HEIGHT,
    Math.max(...graphNodes.map((node) => node.y + node.height), TOP_PADDING) + BOTTOM_PADDING,
  );
  return {
    nodes: graphNodes,
    edges,
    contentSize: {
      width: Math.max(MIN_CONTENT_WIDTH, maxX + RIGHT_PADDING),
      height: contentHeight,
    },
  };
}
