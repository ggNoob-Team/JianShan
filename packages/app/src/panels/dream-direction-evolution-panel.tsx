import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import AlertTriangle from "lucide-react-native/icons/triangle-alert";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import ChevronUp from "lucide-react-native/icons/chevron-up";
import GitBranch from "lucide-react-native/icons/git-branch";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import { ActivityIndicator, ScrollView, Text, View, type LayoutChangeEvent } from "react-native";
import Svg, {
  Circle,
  Defs,
  G,
  Marker,
  Path,
  Pattern,
  Rect,
  Text as SvgText,
} from "react-native-svg";
import { StyleSheet } from "react-native-unistyles";
import type {
  DreamDirectionActivity,
  DreamDirectionNode,
  DreamDirectionSnapshot,
} from "@getpaseo/protocol/dream-evolution";
import { Button } from "@/components/ui/button";
import { CanvasPressTarget } from "@/components/ui/canvas-press-target";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { StatusBadge, type StatusBadgeVariant } from "@/components/ui/status-badge";
import { ZoomableViewport } from "@/components/zoomable-viewport";
import type { ViewportSize, ViewportTransform } from "@/components/zoomable-viewport/geometry";
import { isWeb } from "@/constants/platform";
import { useFetchQuery } from "@/data/query";
import {
  buildDreamDirectionGraph,
  directionTone,
  mergeDreamDirectionSnapshots,
  relatedDreamDirectionNodeIds,
  type DreamDirectionGraph,
  type DreamDirectionGraphNode,
  type DreamDirectionProgressNode,
  type DreamDirectionTone,
} from "@/dream-evolution/direction-model";
import { buildDreamDirectionOverlayPath } from "@/dream-evolution/direction-overlay";
import { ForkDirectionSheet } from "@/dream-evolution/fork-direction-sheet";
import { DirectionProgressRow } from "@/dream-evolution/direction-progress-row";
import {
  directionStatusLabelKey,
  normalizeDirectionStatus,
  resolveDirectionCategory,
  resolveProgressVerdict,
  type DreamDirectionStatus,
  type DreamDirectionVerdict,
} from "@/dream-evolution/direction-presentation";
import { usePaneContext } from "@/panels/pane-context";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useWorkspace } from "@/stores/session-store-hooks";
import { toErrorMessage } from "@/utils/error-messages";

const WIDE_FIT = { padding: 22 } as const;
const NARROW_FIT = { padding: 14 } as const;
const PAGE_SIZE = 200;

interface GraphPalette {
  background: string;
  surface: string;
  surfaceRaised: string;
  border: string;
  text: string;
  muted: string;
  faint: string;
  accent: string;
  success: string;
  warning: string;
  danger: string;
  grid: string;
}

const REFERENCE_GRAPH_PALETTE: GraphPalette = {
  background: "#07111f",
  surface: "#0b1b2c",
  surfaceRaised: "#0d2238",
  border: "#263a55",
  text: "#e8f1fb",
  muted: "#8ca3bc",
  faint: "#526b84",
  accent: "#22d3ee",
  success: "#22c55e",
  warning: "#fbbf24",
  danger: "#fb7185",
  grid: "rgba(148,163,184,0.12)",
};

const DIRECTION_STATUS_ORDER: readonly DreamDirectionStatus[] = [
  "active",
  "supported",
  "challenged",
  "superseded",
  "verified",
  "rejected",
];

function toneBadgeVariant(tone: DreamDirectionTone): StatusBadgeVariant {
  if (tone === "success") return "success";
  if (tone === "warning") return "warning";
  if (tone === "danger") return "error";
  return "muted";
}

function labelOrFallback(t: (key: string) => string, value: string): string {
  return value || t("dreamEvolution.unknown");
}

function truncateSvgLabel(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value;
}

function formatDateTime(value: string | null, locale: string): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function phaseLabel(t: (key: string) => string, phase: string): string {
  const key = `dreamEvolution.phase.${phase}`;
  return t(key) === key ? phase : t(key);
}

interface NodeVisual {
  tag: string;
  status: DreamDirectionStatus | null;
  statusLabel: string;
  symbol: string;
  fill: string;
  stroke: string;
}

interface DirectionStatusVisual {
  symbol: string;
  fill: string;
  stroke: string;
}

function directionStatusVisual(status: DreamDirectionStatus | null): DirectionStatusVisual {
  if (status === "active") return { symbol: "●", fill: "#0f766e", stroke: "#22d3ee" };
  if (status === "supported") return { symbol: "✓", fill: "#115e59", stroke: "#2dd4bf" };
  if (status === "challenged") return { symbol: "!", fill: "#78350f", stroke: "#fbbf24" };
  if (status === "superseded") return { symbol: "↷", fill: "#1e293b", stroke: "#94a3b8" };
  if (status === "verified") return { symbol: "✓", fill: "#166534", stroke: "#86efac" };
  if (status === "rejected") return { symbol: "×", fill: "#78350f", stroke: "#fb7185" };
  return { symbol: "•", fill: "#0b1b2c", stroke: "#64748b" };
}

function directionStatusLabel(
  t: (key: string, options?: Record<string, unknown>) => string,
  status: DreamDirectionStatus | null,
): string {
  if (!status) return t("dreamEvolution.unknown");
  const key = directionStatusLabelKey(status);
  return key ? t(key) : status;
}

function directionNodeVisual(
  node: DreamDirectionNode,
  t: (key: string, options?: Record<string, unknown>) => string,
): NodeVisual {
  const category = resolveDirectionCategory(node);
  const isFork = category === "fork";
  let tag: string;
  if (isFork) {
    tag = t("dreamEvolution.humanFork");
  } else if (category === "human") {
    tag = node.title.includes("澄清")
      ? t("dreamEvolution.humanRejected")
      : t("dreamEvolution.humanApproved");
  } else if (category === "agent") {
    tag = t("dreamEvolution.aiExecution");
  } else if (category === "system") {
    tag = t("dreamEvolution.goalDirection");
  } else {
    tag = labelOrFallback(t, node.direction_source);
  }
  const status = normalizeDirectionStatus(node.status);
  const visual = directionStatusVisual(status);
  return {
    tag,
    status,
    statusLabel: directionStatusLabel(t, status),
    symbol: visual.symbol,
    fill: visual.fill,
    stroke: visual.stroke,
  };
}

function verdictColor(verdict: DreamDirectionVerdict, palette: GraphPalette): string {
  if (verdict === "approved") return palette.success;
  if (verdict === "rejected") return palette.danger;
  if (verdict === "blocked") return palette.warning;
  return palette.muted;
}

type GraphEdgeTone = "muted" | "green" | "red" | "amber" | "cyan";

function graphEdgeTone(
  edge: DreamDirectionGraph["edges"][number],
  graph: DreamDirectionGraph,
): GraphEdgeTone {
  if (edge.kind === "progress") {
    const progress = graph.nodes
      .flatMap((node) => node.progressNodes)
      .find((item) => item.id === edge.to);
    const verdict = progress ? resolveProgressVerdict(progress.event) : "neutral";
    if (verdict === "approved") return "green";
    if (verdict === "rejected") return "red";
    if (verdict === "blocked") return "amber";
    return "cyan";
  }
  const child = graph.nodes.find((node) => node.id === edge.to);
  const status = normalizeDirectionStatus(child?.node.status ?? "");
  if (status === "active") return "cyan";
  if (status === "supported" || status === "verified") return "green";
  if (status === "challenged") return "amber";
  if (status === "rejected") return "red";
  return "muted";
}

function graphEdgeColor(tone: GraphEdgeTone, palette: GraphPalette): string {
  if (tone === "green") return palette.success;
  if (tone === "red") return palette.danger;
  if (tone === "amber") return palette.warning;
  if (tone === "cyan") return palette.accent;
  return palette.muted;
}

function VerdictBadge({
  x,
  y,
  verdict,
  palette,
}: {
  x: number;
  y: number;
  verdict: DreamDirectionVerdict;
  palette: GraphPalette;
}) {
  if (verdict === "neutral") return null;
  const color = verdictColor(verdict, palette);
  let label = "!";
  if (verdict === "approved") label = "✓";
  if (verdict === "rejected") label = "×";
  return (
    <G>
      <Circle cx={x} cy={y} r={10} fill={color} opacity={0.95} />
      <SvgText
        x={x}
        y={y + 4}
        fill={verdict === "blocked" ? "#111827" : "#ffffff"}
        fontSize={13}
        fontWeight="800"
        textAnchor="middle"
      >
        {label}
      </SvgText>
    </G>
  );
}

function StatusGlyph({
  x,
  y,
  symbol,
  color,
}: {
  x: number;
  y: number;
  symbol: string;
  color: string;
}) {
  return (
    <G>
      <Circle cx={x} cy={y} r={10} fill={color} opacity={0.95} />
      <SvgText x={x} y={y + 4} fill="#ffffff" fontSize={12} fontWeight="800" textAnchor="middle">
        {symbol}
      </SvgText>
    </G>
  );
}

interface DirectionGraphSvgProps {
  graph: DreamDirectionGraph;
  palette: GraphPalette;
  showBackground: boolean;
  showEdges: boolean;
  focusNodeId: string | null;
  hoveredNodeId: string | null;
  t: (key: string, options?: Record<string, unknown>) => string;
}

function DirectionGraphSvg({
  graph,
  palette,
  showBackground,
  showEdges,
  focusNodeId,
  hoveredNodeId,
  t,
}: DirectionGraphSvgProps) {
  const relatedNodeIds = focusNodeId ? relatedDreamDirectionNodeIds(graph, focusNodeId) : null;
  const root = graph.nodes.find((item) => !item.node.parent_node_id) ?? graph.nodes[0];
  const axisX = root ? root.x + root.width / 2 : graph.contentSize.width / 2;
  const axisTop = Math.min(...graph.nodes.map((item) => item.y), graph.contentSize.height) - 28;
  const axisBottom = Math.max(...graph.nodes.map((item) => item.y + item.height), 0) + 28;
  return (
    <Svg
      width="100%"
      height="100%"
      viewBox={`0 0 ${graph.contentSize.width} ${graph.contentSize.height}`}
      accessibilityLabel={t("dreamEvolution.directionGraphLabel")}
    >
      {showBackground ? (
        <>
          <Defs>
            <Pattern
              id="direction-grid-native"
              width={30}
              height={30}
              patternUnits="userSpaceOnUse"
            >
              <Path d="M 30 0 L 0 0 L 0 30" fill="none" stroke={palette.grid} strokeWidth={1} />
            </Pattern>
          </Defs>
          <Rect
            x={0}
            y={0}
            width={graph.contentSize.width}
            height={graph.contentSize.height}
            fill={palette.background}
          />
          <Rect
            x={0}
            y={0}
            width={graph.contentSize.width}
            height={graph.contentSize.height}
            fill="url(#direction-grid-native)"
          />
        </>
      ) : null}
      <Path
        d={`M ${axisX} ${axisTop} L ${axisX} ${axisBottom}`}
        fill="none"
        stroke={palette.border}
        strokeWidth={1.4}
        opacity={0.7}
        vectorEffect="non-scaling-stroke"
      />
      {showEdges ? (
        <>
          <Defs>
            {(["muted", "green", "red", "amber", "cyan"] as const).map((tone) => (
              <Marker
                key={tone}
                id={`direction-arrow-${tone}`}
                viewBox="0 0 10 10"
                refX={9}
                refY={5}
                markerWidth={7}
                markerHeight={7}
                orient="auto-start-reverse"
              >
                <Path d="M 0 0 L 10 5 L 0 10 z" fill={graphEdgeColor(tone, palette)} />
              </Marker>
            ))}
          </Defs>
          {graph.edges.map((edge) => {
            const tone = graphEdgeTone(edge, graph);
            return (
              <Path
                key={edge.id}
                d={edge.path}
                fill="none"
                stroke={graphEdgeColor(tone, palette)}
                strokeWidth={edge.kind === "progress" ? 1.6 : 1.8}
                markerEnd={`url(#direction-arrow-${tone})`}
                opacity={
                  edge.dimmed ||
                  (relatedNodeIds && !relatedNodeIds.has(edge.from) && !relatedNodeIds.has(edge.to))
                    ? 0.18
                    : 0.9
                }
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
        </>
      ) : null}
      {graph.nodes.map((item) => (
        <DirectionNodeCard
          key={item.id}
          item={item}
          palette={palette}
          t={t}
          dimmed={item.dimmed || Boolean(relatedNodeIds && !relatedNodeIds.has(item.id))}
          hovered={item.id === hoveredNodeId}
        />
      ))}
    </Svg>
  );
}

function DirectionGraphEdgeOverlay({
  graph,
  palette,
  transform,
  fittedContent,
  viewport,
  focusNodeId,
}: {
  graph: DreamDirectionGraph;
  palette: GraphPalette;
  transform: ViewportTransform;
  fittedContent: ViewportSize;
  viewport: ViewportSize;
  focusNodeId: string | null;
}) {
  const camera = { transform, contentSize: graph.contentSize, fittedContent, viewport };
  const relatedNodeIds = focusNodeId ? relatedDreamDirectionNodeIds(graph, focusNodeId) : null;
  return (
    <Svg
      width={viewport.width}
      height={viewport.height}
      viewBox={`0 0 ${viewport.width} ${viewport.height}`}
    >
      <Defs>
        <Pattern id="direction-grid-overlay" width={30} height={30} patternUnits="userSpaceOnUse">
          <Path d="M 30 0 L 0 0 L 0 30" fill="none" stroke={palette.grid} strokeWidth={1} />
        </Pattern>
        {(["muted", "green", "red", "amber", "cyan"] as const).map((tone) => (
          <Marker
            key={tone}
            id={`direction-arrow-overlay-${tone}`}
            viewBox="0 0 10 10"
            refX={9}
            refY={5}
            markerWidth={7}
            markerHeight={7}
            orient="auto-start-reverse"
          >
            <Path d="M 0 0 L 10 5 L 0 10 z" fill={graphEdgeColor(tone, palette)} />
          </Marker>
        ))}
      </Defs>
      <Rect x={0} y={0} width={viewport.width} height={viewport.height} fill={palette.background} />
      <Rect
        x={0}
        y={0}
        width={viewport.width}
        height={viewport.height}
        fill="url(#direction-grid-overlay)"
      />
      {graph.edges.map((edge) => {
        const tone = graphEdgeTone(edge, graph);
        return (
          <Path
            key={edge.id}
            d={buildDreamDirectionOverlayPath(edge, camera)}
            fill="none"
            stroke={graphEdgeColor(tone, palette)}
            strokeWidth={edge.kind === "progress" ? 1.6 : 1.8}
            markerEnd={`url(#direction-arrow-overlay-${tone})`}
            opacity={
              edge.dimmed ||
              (relatedNodeIds && !relatedNodeIds.has(edge.from) && !relatedNodeIds.has(edge.to))
                ? 0.18
                : 0.9
            }
          />
        );
      })}
    </Svg>
  );
}

function DirectionNodeCard({
  item,
  palette,
  t,
  dimmed,
  hovered,
}: {
  item: DreamDirectionGraphNode;
  palette: GraphPalette;
  t: (key: string, options?: Record<string, unknown>) => string;
  dimmed: boolean;
  hovered: boolean;
}) {
  const visual = directionNodeVisual(item.node, t);
  const opacity = dimmed ? 0.16 : 1;
  const stroke = item.selected || hovered ? "#f8fafc" : visual.stroke;
  return (
    <G opacity={opacity}>
      <Rect
        x={item.x}
        y={item.y}
        width={item.width}
        height={item.height}
        rx={16}
        fill={visual.fill}
        stroke={stroke}
        strokeWidth={item.selected || hovered ? 3 : 1.5}
        vectorEffect="non-scaling-stroke"
      />
      <Circle cx={item.x + 18} cy={item.y + 19} r={4} fill={visual.stroke} />
      <SvgText x={item.x + 28} y={item.y + 23} fill={visual.stroke} fontSize={9} fontWeight="800">
        {truncateSvgLabel(`${visual.tag} · ${visual.statusLabel}`, 34)}
      </SvgText>
      <StatusGlyph
        x={item.x + item.width - 18}
        y={item.y + 19}
        symbol={visual.symbol}
        color={visual.stroke}
      />
      <SvgText
        x={item.x + item.width / 2}
        y={item.y + 43}
        fill={palette.text}
        fontSize={14}
        fontWeight="700"
        textAnchor="middle"
      >
        {truncateSvgLabel(item.node.title, 18)}
      </SvgText>
      <SvgText
        x={item.x + item.width / 2}
        y={item.y + 60}
        fill={palette.muted}
        fontSize={9}
        textAnchor="middle"
      >
        {t("dreamEvolution.roundRange", {
          start: item.node.first_round ?? "—",
          end: item.node.last_round ?? "—",
        })}
        {" · "}
        {t("dreamEvolution.progressCount", { count: item.node.round_count })}
      </SvgText>
      {item.summaryLines.map((line, index) => (
        <SvgText
          key={line}
          x={item.x + item.width / 2}
          y={item.y + 77 + index * 13}
          fill={palette.text}
          fontSize={11}
          textAnchor="middle"
        >
          {line}
        </SvgText>
      ))}
      <SvgText x={item.x + 16} y={item.y + item.height - 14} fill={palette.faint} fontSize={9}>
        {truncateSvgLabel(labelOrFallback(t, item.node.last_decision), 18)}
      </SvgText>
      {item.node.progress_nodes.length > 0 ? (
        <>
          <Rect
            x={item.x + item.width - 70}
            y={item.y + item.height - 27}
            width={58}
            height={18}
            rx={9}
            fill={palette.surface}
            stroke={visual.stroke}
            vectorEffect="non-scaling-stroke"
          />
          <SvgText
            x={item.x + item.width - 58}
            y={item.y + item.height - 14}
            fill={visual.stroke}
            fontSize={9}
          >
            {item.expanded ? t("dreamEvolution.collapse") : t("dreamEvolution.expand")}
          </SvgText>
        </>
      ) : null}
      {item.progressNodes.map((progress) => (
        <ProgressCard key={progress.id} item={progress} palette={palette} t={t} dimmed={dimmed} />
      ))}
      {item.progressOverflow ? (
        <ProgressOverflow
          item={item.progressOverflow}
          t={t}
          palette={palette}
          status={visual.status}
        />
      ) : null}
    </G>
  );
}

function ProgressOverflow({
  item,
  t,
  palette,
  status,
}: {
  item: NonNullable<DreamDirectionGraphNode["progressOverflow"]>;
  t: (key: string, options?: Record<string, unknown>) => string;
  palette: GraphPalette;
  status: DreamDirectionStatus | null;
}) {
  const visual = directionStatusVisual(status);
  return (
    <G>
      <Rect
        x={item.x}
        y={item.y}
        width={item.width}
        height={item.height}
        rx={item.height / 2}
        fill={palette.surfaceRaised}
        stroke={visual.stroke}
        vectorEffect="non-scaling-stroke"
      />
      <SvgText
        x={item.x + item.width / 2}
        y={item.y + 17}
        fill={palette.muted}
        fontSize={10}
        textAnchor="middle"
      >
        {t("dreamEvolution.hiddenProgressCount", { count: item.count })}
      </SvgText>
    </G>
  );
}

function ProgressCard({
  item,
  palette,
  t,
  dimmed,
}: {
  item: DreamDirectionProgressNode;
  palette: GraphPalette;
  t: (key: string, options?: Record<string, unknown>) => string;
  dimmed: boolean;
}) {
  const verdict = resolveProgressVerdict(item.event);
  return (
    <G opacity={dimmed ? 0.16 : 1}>
      <Rect
        x={item.x}
        y={item.y}
        width={item.width}
        height={item.height}
        rx={11}
        fill="#0b1b2c"
        stroke={item.selected ? "#f8fafc" : verdictColor(verdict, palette)}
        strokeWidth={item.selected ? 3 : 1.8}
        vectorEffect="non-scaling-stroke"
      />
      <VerdictBadge
        x={item.x + item.width - 18}
        y={item.y + 18}
        verdict={verdict}
        palette={palette}
      />
      <SvgText x={item.x + 12} y={item.y + 17} fill={palette.accent} fontSize={10} fontWeight="700">
        {t("dreamEvolution.round", { round: item.event.round })} · {phaseLabel(t, item.event.phase)}
      </SvgText>
      {item.summaryLines.map((line, index) => (
        <SvgText
          key={line}
          x={item.x + 12}
          y={item.y + 35 + index * 13}
          fill={palette.text}
          fontSize={10}
        >
          {line}
        </SvgText>
      ))}
      <SvgText x={item.x + 12} y={item.y + item.height - 10} fill={palette.muted} fontSize={9}>
        {labelOrFallback(t, item.event.decision)} · {item.event.progress || "—"}
      </SvgText>
    </G>
  );
}

interface DirectionNodeTargetsProps {
  graph: DreamDirectionGraph;
  t: (key: string, options?: Record<string, unknown>) => string;
  onHoverDirection: (nodeId: string | null) => void;
  onSelectDirection: (nodeId: string) => void;
  onSelectProgress: (nodeId: string, recordId: string) => void;
  onToggleDirection: (nodeId: string) => void;
}

function DirectionNodeTargets({
  graph,
  t,
  onHoverDirection,
  onSelectDirection,
  onSelectProgress,
  onToggleDirection,
}: DirectionNodeTargetsProps) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width > 0 && height > 0) setSize({ width, height });
  }, []);
  return (
    <View onLayout={handleLayout} pointerEvents="box-none" style={styles.hitLayer}>
      {size.width > 0 && size.height > 0
        ? graph.nodes.map((item) => (
            <DirectionNodeTarget
              key={item.id}
              item={item}
              graph={graph}
              layerWidth={size.width}
              layerHeight={size.height}
              t={t}
              onHoverDirection={onHoverDirection}
              onSelectDirection={onSelectDirection}
              onSelectProgress={onSelectProgress}
              onToggleDirection={onToggleDirection}
            />
          ))
        : null}
    </View>
  );
}

function DirectionNodeTarget({
  item,
  graph,
  layerWidth,
  layerHeight,
  t,
  onHoverDirection,
  onSelectDirection,
  onSelectProgress,
  onToggleDirection,
}: {
  item: DreamDirectionGraphNode;
  graph: DreamDirectionGraph;
  layerWidth: number;
  layerHeight: number;
  t: (key: string, options?: Record<string, unknown>) => string;
  onHoverDirection: (nodeId: string | null) => void;
  onSelectDirection: (nodeId: string) => void;
  onSelectProgress: (nodeId: string, recordId: string) => void;
  onToggleDirection: (nodeId: string) => void;
}) {
  const scaleX = layerWidth / graph.contentSize.width;
  const scaleY = layerHeight / graph.contentSize.height;
  const selectDirection = useCallback(
    () => onSelectDirection(item.id),
    [item.id, onSelectDirection],
  );
  const toggleDirection = useCallback(
    () => onToggleDirection(item.id),
    [item.id, onToggleDirection],
  );
  const selectProgress = useCallback(
    (recordId: string) => onSelectProgress(item.id, recordId),
    [item.id, onSelectProgress],
  );
  const hoverDirection = useCallback(() => onHoverDirection(item.id), [item.id, onHoverDirection]);
  const clearHover = useCallback(() => onHoverDirection(null), [onHoverDirection]);
  const nodeStyle = useMemo(
    () => [
      styles.hitTarget,
      {
        left: item.x * scaleX,
        top: item.y * scaleY,
        width: (item.width - (item.node.progress_nodes.length > 0 ? 76 : 0)) * scaleX,
        height: item.height * scaleY,
      },
    ],
    [item.height, item.node.progress_nodes.length, item.width, item.x, item.y, scaleX, scaleY],
  );
  const expandStyle = useMemo(
    () => [
      styles.hitTarget,
      {
        left: (item.x + item.width - 74) * scaleX,
        top: (item.y + item.height - 30) * scaleY,
        width: 66 * scaleX,
        height: 24 * scaleY,
      },
    ],
    [item.height, item.width, item.x, item.y, scaleX, scaleY],
  );
  const resolveNodeStyle = useCallback(() => nodeStyle, [nodeStyle]);
  const resolveExpandStyle = useCallback(() => expandStyle, [expandStyle]);
  return (
    <>
      <CanvasPressTarget
        accessibilityLabel={t("dreamEvolution.directionNodeAccessibility", {
          title: item.node.title,
          direction: item.node.direction,
        })}
        onPress={selectDirection}
        onHoverIn={hoverDirection}
        onHoverOut={clearHover}
        style={resolveNodeStyle}
        testID={`dream-direction-node-${item.id.slice(-8)}`}
      />
      {item.node.progress_nodes.length > 0 ? (
        <CanvasPressTarget
          accessibilityLabel={
            item.expanded
              ? t("dreamEvolution.collapseDirection")
              : t("dreamEvolution.expandDirection")
          }
          onPress={toggleDirection}
          onHoverIn={hoverDirection}
          onHoverOut={clearHover}
          style={resolveExpandStyle}
          testID={`dream-direction-expand-${item.id.slice(-8)}`}
        />
      ) : null}
      {item.progressNodes.map((progress) => (
        <ProgressTarget
          key={progress.id}
          progress={progress}
          nodeId={item.id}
          scaleX={scaleX}
          scaleY={scaleY}
          t={t}
          onHoverDirection={onHoverDirection}
          onPress={selectProgress}
        />
      ))}
    </>
  );
}

function ProgressTarget({
  progress,
  nodeId,
  scaleX,
  scaleY,
  t,
  onHoverDirection,
  onPress,
}: {
  progress: DreamDirectionProgressNode;
  nodeId: string;
  scaleX: number;
  scaleY: number;
  t: (key: string, options?: Record<string, unknown>) => string;
  onHoverDirection: (nodeId: string | null) => void;
  onPress: (recordId: string) => void;
}) {
  const style = useMemo(
    () => [
      styles.hitTarget,
      {
        left: progress.x * scaleX,
        top: progress.y * scaleY,
        width: progress.width * scaleX,
        height: progress.height * scaleY,
      },
    ],
    [progress.height, progress.width, progress.x, progress.y, scaleX, scaleY],
  );
  const handlePress = useCallback(() => onPress(progress.id), [onPress, progress.id]);
  const hoverDirection = useCallback(() => onHoverDirection(nodeId), [nodeId, onHoverDirection]);
  const clearHover = useCallback(() => onHoverDirection(null), [onHoverDirection]);
  const resolveStyle = useCallback(() => style, [style]);
  return (
    <CanvasPressTarget
      accessibilityLabel={t("dreamEvolution.progressNodeAccessibility", {
        round: progress.event.round,
        summary: progress.event.summary,
      })}
      onPress={handlePress}
      onHoverIn={hoverDirection}
      onHoverOut={clearHover}
      style={resolveStyle}
      testID={`dream-direction-progress-${progress.id.slice(-8)}`}
    />
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.infoRow}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={styles.infoValue}>{value || "—"}</Text>
    </View>
  );
}

function canForkDirection(node: DreamDirectionNode | null, forkSupported: boolean): boolean {
  return Boolean(forkSupported && node);
}

function DirectionDetail({
  node,
  locale,
  t,
}: {
  node: DreamDirectionNode;
  locale: string;
  t: (key: string, options?: Record<string, unknown>) => string;
}) {
  return (
    <View style={styles.detailContent}>
      <View style={styles.badgeRow}>
        <StatusBadge
          label={directionStatusLabel(t, normalizeDirectionStatus(node.status))}
          variant={toneBadgeVariant(directionTone(node))}
          size="xs"
        />
        <StatusBadge label={node.direction_source} variant="muted" size="xs" />
        {node.source === "inferred" ? (
          <StatusBadge label={t("dreamEvolution.inferred")} variant="muted" size="xs" />
        ) : null}
      </View>
      <Text style={styles.detailTitle}>{node.title}</Text>
      <Text style={styles.detailStatement}>{node.direction || node.statement}</Text>
      <View style={styles.infoGrid}>
        <InfoRow label={t("dreamEvolution.rationale")} value={node.rationale} />
        <InfoRow
          label={t("dreamEvolution.roundsCovered")}
          value={t("dreamEvolution.roundRange", {
            start: node.first_round ?? "—",
            end: node.last_round ?? "—",
          })}
        />
        <InfoRow label={t("dreamEvolution.lastDecision")} value={node.last_decision} />
        <InfoRow label={t("dreamEvolution.nextAction")} value={node.next_action} />
        <InfoRow
          label={t("dreamEvolution.updatedAt")}
          value={formatDateTime(node.updated_at, locale)}
        />
      </View>
      <View style={styles.progressSection}>
        <Text style={styles.sectionTitle}>{t("dreamEvolution.directionProgress")}</Text>
        {node.progress_nodes.length > 0 ? (
          node.progress_nodes.map((event) => (
            <DirectionProgressRow
              key={event.record_id}
              event={event}
              phaseLabel={phaseLabel(t, event.phase)}
              occurredAt={formatDateTime(event.occurred_at, locale)}
              t={t}
              testID={`dream-direction-detail-round-${event.record_id.slice(-8)}`}
            />
          ))
        ) : (
          <Text style={styles.mutedText}>{t("dreamEvolution.noProgress")}</Text>
        )}
      </View>
    </View>
  );
}

function ProgressDetail({
  node,
  event,
  locale,
  t,
}: {
  node: DreamDirectionNode;
  event: DreamDirectionActivity;
  locale: string;
  t: (key: string, options?: Record<string, unknown>) => string;
}) {
  return (
    <View style={styles.detailContent}>
      <Text style={styles.detailEyebrow}>
        {node.title} · {t("dreamEvolution.progressNode")}
      </Text>
      <Text style={styles.detailTitle}>
        {t("dreamEvolution.round", { round: event.round })} · {phaseLabel(t, event.phase)}
      </Text>
      <View style={styles.badgeRow}>
        <StatusBadge label={event.decision || event.progress} variant="muted" size="xs" />
        <StatusBadge label={event.source} variant="muted" size="xs" />
      </View>
      <View style={styles.infoGrid}>
        <InfoRow label={t("dreamEvolution.summary")} value={event.summary} />
        <InfoRow label={t("dreamEvolution.goalGap")} value={event.goal_gap} />
        <InfoRow label={t("dreamEvolution.nextAction")} value={event.next_action} />
        <InfoRow label={t("dreamEvolution.blockedReason")} value={event.blocked_reason} />
        <InfoRow
          label={t("dreamEvolution.occurredAt")}
          value={formatDateTime(event.occurred_at, locale)}
        />
      </View>
      <View style={styles.evidenceSection}>
        <Text style={styles.sectionTitle}>{t("dreamEvolution.evidence")}</Text>
        {event.evidence.length > 0 ? (
          event.evidence.map((item) => (
            <Text key={`${event.record_id}-${item}`} style={styles.evidence}>
              • {item}
            </Text>
          ))
        ) : (
          <Text style={styles.mutedText}>{t("dreamEvolution.noEvidence")}</Text>
        )}
      </View>
    </View>
  );
}

function DirectionDetailPanel({
  wide,
  selectedDirection,
  selectedProgress,
  snapshot,
  locale,
  t,
}: {
  wide: boolean;
  selectedDirection: DreamDirectionNode | null;
  selectedProgress: DreamDirectionActivity | null;
  snapshot: DreamDirectionSnapshot;
  locale: string;
  t: (key: string, options?: Record<string, unknown>) => string;
}) {
  let content: ReactNode;
  if (selectedProgress && selectedDirection) {
    content = (
      <ProgressDetail node={selectedDirection} event={selectedProgress} locale={locale} t={t} />
    );
  } else if (selectedDirection) {
    content = (
      <DirectionDetail
        key={selectedDirection.node_id}
        node={selectedDirection}
        locale={locale}
        t={t}
      />
    );
  } else {
    content = (
      <View style={styles.emptyDetail}>
        <Text style={styles.detailTitle}>{t("dreamEvolution.selectDirectionHint")}</Text>
        <Text style={styles.mutedText}>{snapshot.history_note}</Text>
      </View>
    );
  }

  return (
    <View style={wide ? styles.detailCard : styles.detailCardNarrow}>
      <ScrollView contentContainerStyle={styles.detailScrollContent} showsVerticalScrollIndicator>
        {content}
      </ScrollView>
    </View>
  );
}

function DirectionEvolutionContent({
  snapshot,
  graph,
  loading,
  error,
  wide,
  selectedDirection,
  selectedProgress,
  expandedNodeIds,
  locale,
  forkSupported,
  forking,
  t,
  onSelectDirection,
  onSelectProgress,
  onToggleDirection,
  onExpandAll,
  onCollapseAll,
  onOpenFork,
  onRefresh,
}: {
  snapshot: DreamDirectionSnapshot | null;
  graph: DreamDirectionGraph | null;
  loading: boolean;
  error: string | null;
  wide: boolean;
  selectedDirection: DreamDirectionNode | null;
  selectedProgress: DreamDirectionActivity | null;
  expandedNodeIds: ReadonlySet<string>;
  locale: string;
  forkSupported: boolean;
  forking: boolean;
  t: (key: string, options?: Record<string, unknown>) => string;
  onSelectDirection: (nodeId: string) => void;
  onSelectProgress: (nodeId: string, recordId: string) => void;
  onToggleDirection: (nodeId: string) => void;
  onExpandAll: () => void;
  onCollapseAll: () => void;
  onOpenFork: () => void;
  onRefresh: () => void;
}) {
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [detailCollapsed, setDetailCollapsed] = useState(false);
  const toggleDetail = useCallback(() => {
    setDetailCollapsed((current) => !current);
  }, []);
  const focusNodeId = hoveredNodeId;
  const canForkSelected = canForkDirection(selectedDirection, forkSupported);
  const renderGraphOverlay = useMemo(() => {
    if (!isWeb || !graph) return undefined;
    return ({
      transform,
      fittedContent,
      viewport,
    }: {
      transform: ViewportTransform;
      fittedContent: ViewportSize;
      viewport: ViewportSize;
    }) => (
      <DirectionGraphEdgeOverlay
        graph={graph}
        transform={transform}
        fittedContent={fittedContent}
        viewport={viewport}
        focusNodeId={focusNodeId}
        palette={REFERENCE_GRAPH_PALETTE}
      />
    );
  }, [focusNodeId, graph]);

  if (loading) {
    return (
      <View style={styles.centeredState}>
        <ActivityIndicator color={styles.spinner.color} />
        <Text style={styles.stateText}>{t("dreamEvolution.loading")}</Text>
      </View>
    );
  }
  if (error) {
    return (
      <View style={styles.centeredState}>
        <AlertTriangle size={24} color={styles.dangerIcon.color} />
        <Text style={styles.stateTitle}>{t("dreamEvolution.loadFailed")}</Text>
        <Text style={styles.stateText}>{error}</Text>
        <Button size="sm" variant="outline" onPress={onRefresh}>
          {t("dreamEvolution.retry")}
        </Button>
      </View>
    );
  }
  if (!snapshot || !graph || graph.nodes.length === 0) {
    return (
      <View style={styles.centeredState}>
        <GitBranch size={26} color={styles.mutedIcon.color} />
        <Text style={styles.stateTitle}>{t("dreamEvolution.emptyTitle")}</Text>
        <Text style={styles.stateText}>{t("dreamEvolution.emptyDescription")}</Text>
      </View>
    );
  }

  const graphCard = (
    <View style={[styles.graphCard, !wide && styles.graphCardNarrow]}>
      <View style={styles.graphHeader}>
        <View style={styles.graphHeaderMeta}>
          <Text style={styles.graphHeaderText}>
            {t("dreamEvolution.directionCount", {
              count: snapshot.pagination.total_nodes,
            })}
          </Text>
          <Text style={styles.graphStatusPill}>{snapshot.task.status}</Text>
        </View>
        <View style={styles.graphHeaderActions}>
          {forkSupported ? (
            <Button
              size="sm"
              variant="outline"
              leftIcon={GitBranch}
              disabled={!canForkSelected || forking}
              loading={forking}
              onPress={onOpenFork}
              style={styles.graphHeaderButton}
              textStyle={styles.graphHeaderButtonText}
              testID="dream-direction-fork-open"
            >
              {t("dreamEvolution.fork")}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            leftIcon={expandedNodeIds.size > 0 ? ChevronUp : ChevronDown}
            onPress={expandedNodeIds.size > 0 ? onCollapseAll : onExpandAll}
            style={styles.graphHeaderButton}
            textStyle={styles.graphHeaderButtonText}
          >
            {expandedNodeIds.size > 0
              ? t("dreamEvolution.collapseAll")
              : t("dreamEvolution.expandAll")}
          </Button>
        </View>
      </View>
      <ZoomableViewport
        accessibilityLabel={t("dreamEvolution.directionGraphLabel")}
        contentSize={graph.contentSize}
        fit={wide ? WIDE_FIT : NARROW_FIT}
        freePan
        initialScale={1}
        maxScale={Number.POSITIVE_INFINITY}
        minScale={0.35}
        renderOverlay={renderGraphOverlay}
        showResetControl
        showZoomControls={false}
        style={styles.graphViewport}
        testID="dream-direction-evolution-graph"
      >
        <DirectionGraphSvg
          graph={graph}
          focusNodeId={focusNodeId}
          hoveredNodeId={hoveredNodeId}
          palette={REFERENCE_GRAPH_PALETTE}
          showBackground={!isWeb}
          showEdges={!isWeb}
          t={t}
        />
        <DirectionNodeTargets
          graph={graph}
          t={t}
          onHoverDirection={setHoveredNodeId}
          onSelectDirection={onSelectDirection}
          onSelectProgress={onSelectProgress}
          onToggleDirection={onToggleDirection}
        />
      </ZoomableViewport>
      <View style={styles.graphLegend}>
        {DIRECTION_STATUS_ORDER.map((status) => {
          const visual = directionStatusVisual(status);
          return (
            <Text key={status} style={styles.legendItem}>
              <Text style={[styles.legendSymbol, { color: visual.stroke }]}>{visual.symbol}</Text>{" "}
              {directionStatusLabel(t, status)}
            </Text>
          );
        })}
      </View>
    </View>
  );

  const detail = (
    <DirectionDetailPanel
      wide={wide}
      selectedDirection={selectedDirection}
      selectedProgress={selectedProgress}
      snapshot={snapshot}
      locale={locale}
      t={t}
    />
  );

  const detailToggle = (
    <View style={styles.detailToggleRail}>
      <ToolbarButton
        label={
          detailCollapsed ? t("dreamEvolution.expandDetail") : t("dreamEvolution.collapseDetail")
        }
        onPress={toggleDetail}
        style={styles.detailToggleButton}
        testID="dream-direction-detail-toggle"
      >
        {detailCollapsed ? (
          <ChevronLeft size={16} color={styles.detailToggleIcon.color} />
        ) : (
          <ChevronRight size={16} color={styles.detailToggleIcon.color} />
        )}
      </ToolbarButton>
    </View>
  );

  if (wide) {
    return (
      <View style={styles.bodyWide}>
        {graphCard}
        {detailToggle}
        {detailCollapsed ? null : detail}
      </View>
    );
  }
  return (
    <ScrollView contentContainerStyle={styles.bodyNarrow} nestedScrollEnabled>
      {graphCard}
      {detail}
    </ScrollView>
  );
}

export function DreamDirectionEvolutionPanel() {
  const { t, i18n } = useTranslation();
  const {
    workspace: { serverId, workspaceId },
    target,
  } = usePaneContext();
  const client = useHostRuntimeClient(serverId);
  const supported = useHostFeature(serverId, "dreamEvolutionDirection");
  const forkSupported = useHostFeature(serverId, "dreamEvolutionForkDirectionRestart");
  const workspace = useWorkspace(serverId, workspaceId);
  const projectName = workspace?.projectDisplayName?.trim() || t("sidebar.help.appName");
  const [selectedDirectionId, setSelectedDirectionId] = useState<string | null>(null);
  const [selectedProgressId, setSelectedProgressId] = useState<string | null>(null);
  const [expandedNodeIds, setExpandedNodeIds] = useState<Set<string>>(new Set());
  const [containerWidth, setContainerWidth] = useState(0);
  const [forkSheetOpen, setForkSheetOpen] = useState(false);
  const [forking, setForking] = useState(false);
  const [forkError, setForkError] = useState<string | null>(null);
  const wide = containerWidth >= 840;

  if (target.kind !== "dream_evolution") {
    throw new Error("DreamDirectionEvolutionPanel requires a dream_evolution target");
  }

  const query = useFetchQuery({
    queryKey: ["dream-direction-evolution", serverId, workspaceId, target.agentId],
    queryFn: async () => {
      if (!client) throw new Error(t("dreamEvolution.hostOffline"));
      const pages: DreamDirectionSnapshot[] = [];
      let page = 0;
      while (true) {
        const result = await client.getDreamDirectionEvolution({
          workspaceId,
          agentId: target.agentId,
          includeInferred: true,
          page,
          pageSize: PAGE_SIZE,
        });
        if (result.error) throw new Error(result.error);
        if (!result.snapshot) throw new Error(t("dreamEvolution.taskMissing"));
        pages.push(result.snapshot);
        if (!result.snapshot.pagination.has_older) break;
        page = result.snapshot.pagination.page + 1;
        if (page >= 100) throw new Error(t("dreamEvolution.loadFailed"));
      }
      return mergeDreamDirectionSnapshots(pages);
    },
    enabled: Boolean(client && supported && workspaceId),
    dataShape: "value",
    staleTimeMs: 5_000,
  });
  const snapshot = query.data ?? null;
  const nodes = useMemo(
    () => (snapshot ? [...snapshot.context_nodes, ...snapshot.nodes] : []),
    [snapshot],
  );
  const selectedDirection = useMemo(
    () => nodes.find((node) => node.node_id === selectedDirectionId) ?? null,
    [nodes, selectedDirectionId],
  );
  const selectedProgress = useMemo(
    () =>
      selectedDirection?.progress_nodes.find((event) => event.record_id === selectedProgressId) ??
      null,
    [selectedDirection, selectedProgressId],
  );
  const graph = useMemo(
    () =>
      snapshot
        ? buildDreamDirectionGraph(snapshot, {
            selectedNodeId: selectedDirectionId,
            selectedProgressId,
            expandedNodeIds,
          })
        : null,
    [expandedNodeIds, selectedDirectionId, selectedProgressId, snapshot],
  );

  useEffect(() => {
    if (!snapshot) return;
    if (selectedDirectionId && nodes.some((node) => node.node_id === selectedDirectionId)) return;
    const latest = snapshot.nodes.at(-1);
    setSelectedDirectionId(latest?.node_id ?? snapshot.context_nodes.at(-1)?.node_id ?? null);
    setSelectedProgressId(null);
  }, [nodes, selectedDirectionId, snapshot]);

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const nextWidth = event.nativeEvent.layout.width;
    if (nextWidth > 0) setContainerWidth(nextWidth);
  }, []);
  const handleSelectDirection = useCallback((nodeId: string) => {
    setForkError(null);
    setForkSheetOpen(false);
    setSelectedDirectionId(nodeId || null);
    setSelectedProgressId(null);
  }, []);
  const handleSelectProgress = useCallback((nodeId: string, recordId: string) => {
    setForkError(null);
    setForkSheetOpen(false);
    setSelectedDirectionId(nodeId);
    setSelectedProgressId(recordId);
  }, []);
  const handleToggleDirection = useCallback((nodeId: string) => {
    setForkSheetOpen(false);
    if (!nodeId) {
      setExpandedNodeIds(new Set());
      return;
    }
    setExpandedNodeIds((current) => {
      const next = new Set(current);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
    setSelectedDirectionId(nodeId);
    setSelectedProgressId(null);
  }, []);
  const handleExpandAll = useCallback(() => {
    setExpandedNodeIds(
      new Set(nodes.filter((node) => node.progress_nodes.length > 0).map((node) => node.node_id)),
    );
  }, [nodes]);
  const handleCollapseAll = useCallback(() => setExpandedNodeIds(new Set()), []);
  const handleRefresh = useCallback(() => void query.refetch(), [query]);
  const handleOpenFork = useCallback(() => {
    setForkError(null);
    setForkSheetOpen(true);
  }, []);
  const handleCloseFork = useCallback(() => {
    if (forking) return;
    setForkSheetOpen(false);
  }, [forking]);
  const handleFork = useCallback(
    async (node: DreamDirectionNode, direction: string) => {
      if (!client) {
        setForkError(
          t("dreamEvolution.forkUnavailable", { error: t("dreamEvolution.forkNoAnchor") }),
        );
        return;
      }
      if (!direction.trim()) {
        setForkError(t("dreamEvolution.forkDirectionRequired"));
        return;
      }
      setForkError(null);
      setForking(true);
      try {
        const result = await client.forkDreamEvolution({
          workspaceId,
          agentId: target.agentId,
          direction: direction.trim(),
          directionNodeId: node.node_id,
        });
        if (result.error) throw new Error(result.error);
        if (!result.fork) throw new Error(t("dreamEvolution.forkFailed"));
        await query.refetch();
        setForkSheetOpen(false);
      } catch (error) {
        setForkError(toErrorMessage(error) || t("dreamEvolution.forkFailed"));
      } finally {
        setForking(false);
      }
    },
    [client, query, t, target.agentId, workspaceId],
  );

  if (!supported) {
    return (
      <View style={styles.centeredState}>
        <AlertTriangle size={24} color={styles.mutedIcon.color} />
        <Text style={styles.stateTitle}>{t("dreamEvolution.unsupported")}</Text>
      </View>
    );
  }

  return (
    <View style={styles.root} onLayout={handleLayout}>
      <View style={styles.header}>
        <View style={styles.headerText}>
          <Text style={styles.eyebrow}>{t("dreamEvolution.directionBranches")}</Text>
          <Text style={styles.title} numberOfLines={2}>
            {snapshot?.task.title ?? t("dreamEvolution.tabLabel")}
          </Text>
          {snapshot ? (
            <Text style={styles.subtitle} numberOfLines={2}>
              {snapshot.task.direction}
            </Text>
          ) : null}
        </View>
        <Button
          size="sm"
          variant="ghost"
          leftIcon={RefreshCw}
          disabled={query.isFetching}
          onPress={handleRefresh}
          testID="dream-direction-refresh"
        >
          {t("dreamEvolution.refresh")}
        </Button>
      </View>
      <DirectionEvolutionContent
        snapshot={snapshot}
        graph={graph}
        loading={query.isPending && !snapshot}
        error={query.isError ? query.error.message : null}
        wide={wide}
        selectedDirection={selectedDirection}
        selectedProgress={selectedProgress}
        expandedNodeIds={expandedNodeIds}
        locale={i18n.language}
        forkSupported={forkSupported}
        forking={forking}
        t={t}
        onSelectDirection={handleSelectDirection}
        onSelectProgress={handleSelectProgress}
        onToggleDirection={handleToggleDirection}
        onExpandAll={handleExpandAll}
        onCollapseAll={handleCollapseAll}
        onOpenFork={handleOpenFork}
        onRefresh={handleRefresh}
      />
      <ForkDirectionSheet
        visible={forkSheetOpen}
        node={selectedDirection}
        projectName={projectName}
        forking={forking}
        error={forkError}
        onClose={handleCloseFork}
        onSubmit={handleFork}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { flex: 1, minWidth: 0, minHeight: 0, backgroundColor: theme.colors.surface0 },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
    paddingTop: theme.spacing[4],
    paddingBottom: theme.spacing[3],
  },
  headerText: { flex: 1, minWidth: 0, gap: theme.spacing[1] },
  eyebrow: {
    color: theme.colors.accent,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
    fontWeight: theme.fontWeight.medium,
  },
  subtitle: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm, lineHeight: 19 },
  bodyWide: {
    flex: 1,
    flexDirection: "row",
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    minHeight: 0,
  },
  bodyNarrow: { padding: theme.spacing[3], gap: theme.spacing[3] },
  graphCard: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    borderWidth: 1,
    borderColor: "#263a55",
    borderRadius: theme.borderRadius.lg,
    overflow: "hidden",
    backgroundColor: "#07111f",
  },
  graphCardNarrow: { flex: 0, height: 620, minHeight: 620 },
  graphHeader: {
    minHeight: 38,
    paddingHorizontal: theme.spacing[3],
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: 1,
    borderBottomColor: "#263a55",
    backgroundColor: "#0c182a",
  },
  graphHeaderMeta: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  graphHeaderText: { color: "#8ca3bc", fontSize: theme.fontSize.sm },
  graphStatusPill: {
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "rgba(251,191,36,0.3)",
    color: "#fde68a",
    fontSize: 10,
  },
  graphHeaderActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  graphHeaderButton: { backgroundColor: "#0a1829", borderColor: "#263a55" },
  graphHeaderButtonText: { color: "#8ca3bc" },
  graphViewport: { flex: 1 },
  graphLegend: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderTopWidth: 1,
    borderTopColor: "#263a55",
    backgroundColor: "#0c182a",
  },
  legendItem: { color: "#8ca3bc", fontSize: 10 },
  legendSymbol: { fontWeight: "800" },
  detailCard: {
    width: 370,
    minWidth: 300,
    borderWidth: 1,
    borderColor: "#263a55",
    borderRadius: theme.borderRadius.lg,
    overflow: "hidden",
    backgroundColor: "#0c182a",
  },
  detailCardNarrow: {
    borderWidth: 1,
    borderColor: "#263a55",
    borderRadius: theme.borderRadius.lg,
    backgroundColor: "#0c182a",
  },
  detailToggleRail: { width: 20, alignItems: "center", justifyContent: "center" },
  detailToggleButton: {
    width: 28,
    height: 44,
    paddingHorizontal: 0,
    paddingVertical: 0,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#263a55",
    backgroundColor: "#0c182a",
  },
  detailToggleIcon: { color: "#8ca3bc" },
  detailScrollContent: { padding: theme.spacing[4] },
  detailContent: { gap: theme.spacing[3] },
  detailEyebrow: {
    color: "#22d3ee",
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  badgeRow: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[1] },
  detailTitle: {
    color: "#e8f1fb",
    fontSize: theme.fontSize.lg,
    fontWeight: theme.fontWeight.medium,
  },
  detailStatement: {
    color: "#8ca3bc",
    fontSize: theme.fontSize.sm,
    lineHeight: 19,
  },
  infoGrid: { gap: theme.spacing[2] },
  infoRow: {
    gap: theme.spacing[1],
    padding: theme.spacing[3],
    borderWidth: 1,
    borderColor: "#263a55",
    borderRadius: theme.borderRadius.md,
    backgroundColor: "#0b1b2c",
  },
  infoLabel: {
    color: "#8ca3bc",
    fontSize: theme.fontSize.sm,
    textTransform: "uppercase",
  },
  infoValue: { color: "#e8f1fb", fontSize: theme.fontSize.sm, lineHeight: 19 },
  evidenceSection: { gap: theme.spacing[2] },
  progressSection: { gap: theme.spacing[2] },
  sectionTitle: {
    color: "#e8f1fb",
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  evidence: { color: "#8ca3bc", fontSize: theme.fontSize.sm, lineHeight: 19 },
  mutedText: { color: "#8ca3bc", fontSize: theme.fontSize.sm, lineHeight: 19 },
  emptyDetail: { gap: theme.spacing[2] },
  centeredState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[2],
    padding: theme.spacing[6],
  },
  stateTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    textAlign: "center",
  },
  stateText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    textAlign: "center",
    maxWidth: 420,
  },
  hitLayer: { ...StyleSheet.absoluteFillObject },
  hitTarget: { position: "absolute", minHeight: 0, padding: 0 },
  mutedIcon: { color: theme.colors.foregroundMuted },
  dangerIcon: { color: theme.colors.statusDanger },
  spinner: { color: theme.colors.accent },
}));
