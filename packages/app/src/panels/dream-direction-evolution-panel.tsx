import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ChevronDown, ChevronUp, GitBranch, RefreshCw } from "lucide-react-native";
import { ActivityIndicator, ScrollView, Text, View, type LayoutChangeEvent } from "react-native";
import Svg, { Circle, Defs, G, Marker, Path, Rect, Text as SvgText } from "react-native-svg";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type {
  DreamDirectionActivity,
  DreamDirectionNode,
  DreamDirectionSnapshot,
} from "@getpaseo/protocol/dream-evolution";
import { Button } from "@/components/ui/button";
import { CanvasPressTarget } from "@/components/ui/canvas-press-target";
import { StatusBadge, type StatusBadgeVariant } from "@/components/ui/status-badge";
import { EditingTextInput as TextInput } from "@/components/ui/text-input";
import { ZoomableViewport } from "@/components/zoomable-viewport";
import type { ViewportSize, ViewportTransform } from "@/components/zoomable-viewport/geometry";
import { isWeb } from "@/constants/platform";
import { useFetchQuery } from "@/data/query";
import {
  buildDreamDirectionGraph,
  directionTone,
  mergeDreamDirectionSnapshots,
  type DreamDirectionGraph,
  type DreamDirectionGraphNode,
  type DreamDirectionProgressNode,
  type DreamDirectionTone,
} from "@/dream-evolution/direction-model";
import { buildDreamDirectionOverlayPath } from "@/dream-evolution/direction-overlay";
import { usePaneContext } from "@/panels/pane-context";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useWorkspace } from "@/stores/session-store-hooks";
import type { Theme } from "@/styles/theme";
import { toErrorMessage } from "@/utils/error-messages";

const WIDE_FIT = { padding: 22 } as const;
const NARROW_FIT = { padding: 14 } as const;
const PAGE_SIZE = 200;

const ThemedGraphSvg = withUnistyles(DirectionGraphSvg);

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
}

const paletteMapping = (theme: Theme): { palette: GraphPalette } => ({
  palette: {
    background: theme.colors.surface0,
    surface: theme.colors.surface1,
    surfaceRaised: theme.colors.surface2,
    border: theme.colors.border,
    text: theme.colors.foreground,
    muted: theme.colors.foregroundMuted,
    faint: theme.colors.foregroundExtraMuted,
    accent: theme.colors.accent,
    success: theme.colors.statusSuccess,
    warning: theme.colors.statusWarning,
    danger: theme.colors.statusDanger,
  },
});

function toneColor(tone: DreamDirectionTone, palette: GraphPalette): string {
  if (tone === "success") return palette.success;
  if (tone === "warning") return palette.warning;
  if (tone === "danger") return palette.danger;
  if (tone === "accent") return palette.accent;
  return palette.muted;
}

function toneBadgeVariant(tone: DreamDirectionTone): StatusBadgeVariant {
  if (tone === "success") return "success";
  if (tone === "warning") return "warning";
  if (tone === "danger") return "error";
  return "muted";
}

function labelOrFallback(t: (key: string) => string, value: string): string {
  return value || t("dreamEvolution.unknown");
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

interface DirectionGraphSvgProps {
  graph: DreamDirectionGraph;
  palette: GraphPalette;
  showBackground: boolean;
  showEdges: boolean;
  t: (key: string, options?: Record<string, unknown>) => string;
}

function DirectionGraphSvg({
  graph,
  palette,
  showBackground,
  showEdges,
  t,
}: DirectionGraphSvgProps) {
  return (
    <Svg
      width="100%"
      height="100%"
      viewBox={`0 0 ${graph.contentSize.width} ${graph.contentSize.height}`}
      accessibilityLabel={t("dreamEvolution.directionGraphLabel")}
    >
      {showEdges ? (
        <>
          <Defs>
            <Marker
              id="direction-arrow"
              viewBox="0 0 10 10"
              refX={9}
              refY={5}
              markerWidth={7}
              markerHeight={7}
              orient="auto-start-reverse"
            >
              <Path d="M 0 0 L 10 5 L 0 10 z" fill={palette.muted} />
            </Marker>
          </Defs>
          {graph.edges.map((edge) => (
            <Path
              key={edge.id}
              d={edge.path}
              fill="none"
              stroke={edge.kind === "progress" ? palette.faint : palette.muted}
              strokeWidth={edge.kind === "progress" ? 1.2 : 1.4}
              strokeDasharray={edge.kind === "progress" ? "5 4" : undefined}
              markerEnd="url(#direction-arrow)"
              opacity={edge.dimmed ? 0.35 : 0.8}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </>
      ) : null}
      {showBackground ? (
        <Rect
          x={0}
          y={0}
          width={graph.contentSize.width}
          height={graph.contentSize.height}
          fill={palette.background}
        />
      ) : null}
      {graph.nodes.map((item) => (
        <DirectionNodeCard key={item.id} item={item} palette={palette} t={t} />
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
}: {
  graph: DreamDirectionGraph;
  palette: GraphPalette;
  transform: ViewportTransform;
  fittedContent: ViewportSize;
  viewport: ViewportSize;
}) {
  const camera = { transform, fittedContent, viewport };
  return (
    <Svg
      width={viewport.width}
      height={viewport.height}
      viewBox={`0 0 ${viewport.width} ${viewport.height}`}
    >
      <Defs>
        <Marker
          id="direction-arrow-overlay"
          viewBox="0 0 10 10"
          refX={9}
          refY={5}
          markerWidth={7}
          markerHeight={7}
          orient="auto-start-reverse"
        >
          <Path d="M 0 0 L 10 5 L 0 10 z" fill={palette.muted} />
        </Marker>
      </Defs>
      {graph.edges.map((edge) => (
        <Path
          key={edge.id}
          d={buildDreamDirectionOverlayPath(edge, camera)}
          fill="none"
          stroke={edge.kind === "progress" ? palette.faint : palette.muted}
          strokeWidth={edge.kind === "progress" ? 1.2 : 1.4}
          strokeDasharray={edge.kind === "progress" ? "5 4" : undefined}
          markerEnd="url(#direction-arrow-overlay)"
          opacity={edge.dimmed ? 0.35 : 0.8}
        />
      ))}
    </Svg>
  );
}

const ThemedDirectionGraphEdgeOverlay = withUnistyles(DirectionGraphEdgeOverlay);

function DirectionNodeCard({
  item,
  palette,
  t,
}: {
  item: DreamDirectionGraphNode;
  palette: GraphPalette;
  t: (key: string, options?: Record<string, unknown>) => string;
}) {
  const accent = toneColor(item.tone, palette);
  const fill = item.dimmed ? palette.surface : palette.surfaceRaised;
  return (
    <G>
      <Rect
        x={item.x}
        y={item.y}
        width={item.width}
        height={item.height}
        rx={16}
        fill={fill}
        stroke={item.selected ? palette.accent : palette.border}
        strokeWidth={item.selected ? 2.4 : 1}
        opacity={item.dimmed ? 0.55 : 1}
        vectorEffect="non-scaling-stroke"
      />
      <Rect x={item.x} y={item.y + 16} width={4} height={item.height - 32} rx={2} fill={accent} />
      <Circle cx={item.x + 23} cy={item.y + 22} r={4.5} fill={accent} />
      <SvgText x={item.x + 35} y={item.y + 26} fill={palette.text} fontSize={12} fontWeight="600">
        {item.node.title}
      </SvgText>
      <SvgText x={item.x + 16} y={item.y + 47} fill={palette.muted} fontSize={10}>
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
          x={item.x + 16}
          y={item.y + 64 + index * 14}
          fill={palette.text}
          fontSize={11}
        >
          {line}
        </SvgText>
      ))}
      <SvgText x={item.x + 16} y={item.y + item.height - 14} fill={palette.faint} fontSize={9}>
        {labelOrFallback(t, item.node.direction_source)} ·{" "}
        {labelOrFallback(t, item.node.last_decision)}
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
            stroke={palette.border}
            vectorEffect="non-scaling-stroke"
          />
          <SvgText
            x={item.x + item.width - 58}
            y={item.y + item.height - 14}
            fill={palette.muted}
            fontSize={9}
          >
            {item.expanded ? t("dreamEvolution.collapse") : t("dreamEvolution.expand")}
          </SvgText>
        </>
      ) : null}
      {item.progressNodes.map((progress) => (
        <ProgressCard key={progress.id} item={progress} palette={palette} t={t} />
      ))}
    </G>
  );
}

function ProgressCard({
  item,
  palette,
  t,
}: {
  item: DreamDirectionProgressNode;
  palette: GraphPalette;
  t: (key: string, options?: Record<string, unknown>) => string;
}) {
  return (
    <G>
      <Rect
        x={item.x}
        y={item.y}
        width={item.width}
        height={item.height}
        rx={11}
        fill={palette.surface}
        stroke={item.selected ? palette.accent : palette.border}
        strokeWidth={item.selected ? 2 : 1}
        vectorEffect="non-scaling-stroke"
      />
      <SvgText x={item.x + 12} y={item.y + 20} fill={palette.accent} fontSize={10} fontWeight="600">
        {t("dreamEvolution.round", { round: item.event.round })} · {phaseLabel(t, item.event.phase)}
      </SvgText>
      {item.summaryLines.map((line, index) => (
        <SvgText
          key={line}
          x={item.x + 12}
          y={item.y + 38 + index * 13}
          fill={palette.text}
          fontSize={10}
        >
          {line}
        </SvgText>
      ))}
      <SvgText x={item.x + 12} y={item.y + item.height - 12} fill={palette.muted} fontSize={9}>
        {labelOrFallback(t, item.event.decision)} · {item.event.progress || "—"}
      </SvgText>
    </G>
  );
}

interface DirectionNodeTargetsProps {
  graph: DreamDirectionGraph;
  t: (key: string, options?: Record<string, unknown>) => string;
  onSelectDirection: (nodeId: string) => void;
  onSelectProgress: (nodeId: string, recordId: string) => void;
  onToggleDirection: (nodeId: string) => void;
}

function DirectionNodeTargets({
  graph,
  t,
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
  onSelectDirection,
  onSelectProgress,
  onToggleDirection,
}: {
  item: DreamDirectionGraphNode;
  graph: DreamDirectionGraph;
  layerWidth: number;
  layerHeight: number;
  t: (key: string, options?: Record<string, unknown>) => string;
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
          style={resolveExpandStyle}
          testID={`dream-direction-expand-${item.id.slice(-8)}`}
        />
      ) : null}
      {item.progressNodes.map((progress) => (
        <ProgressTarget
          key={progress.id}
          progress={progress}
          scaleX={scaleX}
          scaleY={scaleY}
          t={t}
          onPress={selectProgress}
        />
      ))}
    </>
  );
}

function ProgressTarget({
  progress,
  scaleX,
  scaleY,
  t,
  onPress,
}: {
  progress: DreamDirectionProgressNode;
  scaleX: number;
  scaleY: number;
  t: (key: string, options?: Record<string, unknown>) => string;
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
  const resolveStyle = useCallback(() => style, [style]);
  return (
    <CanvasPressTarget
      accessibilityLabel={t("dreamEvolution.progressNodeAccessibility", {
        round: progress.event.round,
        summary: progress.event.summary,
      })}
      onPress={handlePress}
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

function DirectionDetail({
  node,
  locale,
  projectName,
  forkSupported,
  forkProgressSupported,
  forking,
  forkError,
  t,
  onFork,
}: {
  node: DreamDirectionNode;
  locale: string;
  projectName: string;
  forkSupported: boolean;
  forkProgressSupported: boolean;
  forking: boolean;
  forkError: string | null;
  t: (key: string, options?: Record<string, unknown>) => string;
  onFork: (node: DreamDirectionNode, direction: string) => void;
}) {
  const [forkDirection, setForkDirection] = useState("");
  const fork = useCallback(() => onFork(node, forkDirection.trim()), [forkDirection, node, onFork]);
  return (
    <View style={styles.detailContent}>
      <View style={styles.badgeRow}>
        <StatusBadge
          label={node.status}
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
      <View style={styles.evidenceSection}>
        <Text style={styles.sectionTitle}>{t("dreamEvolution.evidence")}</Text>
        {node.evidence.length > 0 ? (
          node.evidence.map((item) => (
            <Text key={`${node.node_id}-${item}`} style={styles.evidence}>
              • {item}
            </Text>
          ))
        ) : (
          <Text style={styles.mutedText}>{t("dreamEvolution.noEvidence")}</Text>
        )}
      </View>
      <View style={styles.progressSection}>
        <Text style={styles.sectionTitle}>{t("dreamEvolution.directionProgress")}</Text>
        {node.progress_nodes.length > 0 ? (
          node.progress_nodes.map((event) => (
            <View key={event.record_id} style={styles.progressRow}>
              <Text style={styles.progressRound}>
                {t("dreamEvolution.round", { round: event.round })} · {phaseLabel(t, event.phase)}
              </Text>
              <Text style={styles.progressSummary}>{event.summary || "—"}</Text>
            </View>
          ))
        ) : (
          <Text style={styles.mutedText}>{t("dreamEvolution.noProgress")}</Text>
        )}
      </View>
      {forkSupported ? (
        <View style={styles.forkSection}>
          {node.forkable && (node.fork_progress_id || node.fork_node_id) ? (
            <>
              {forkProgressSupported && node.fork_progress_id ? (
                <View style={styles.forkField}>
                  <Text style={styles.forkLabel}>{t("dreamEvolution.direction")}</Text>
                  <TextInput
                    initialValue={forkDirection}
                    onChangeText={setForkDirection}
                    multiline
                    placeholder={t("dreamEvolution.forkDirectionPlaceholder")}
                    placeholderTextColor={styles.forkPlaceholder.color}
                    style={styles.forkInput}
                    accessibilityLabel={t("dreamEvolution.forkDirectionPlaceholder")}
                    testID="dream-direction-fork-direction"
                  />
                </View>
              ) : null}
              <Button
                size="md"
                variant="outline"
                accessibilityLabel={t("dreamEvolution.forkInWorkspace", { project: projectName })}
                loading={forking}
                disabled={forking}
                onPress={fork}
                testID="dream-direction-fork"
              >
                {t("dreamEvolution.forkInWorkspace", { project: projectName })}
              </Button>
              <Text style={styles.forkHint}>{t("dreamEvolution.forkDirectionHint")}</Text>
            </>
          ) : (
            <Text style={styles.forkUnavailable}>
              {t("dreamEvolution.forkUnavailable", {
                error: node.fork_error || t("dreamEvolution.forkNoAnchor"),
              })}
            </Text>
          )}
          {forkError ? (
            <Text accessibilityRole="alert" style={styles.forkError}>
              {forkError}
            </Text>
          ) : null}
        </View>
      ) : null}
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
  projectName,
  forkSupported,
  forkProgressSupported,
  forking,
  forkError,
  t,
  onSelectDirection,
  onSelectProgress,
  onToggleDirection,
  onExpandAll,
  onCollapseAll,
  onFork,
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
  projectName: string;
  forkSupported: boolean;
  forkProgressSupported: boolean;
  forking: boolean;
  forkError: string | null;
  t: (key: string, options?: Record<string, unknown>) => string;
  onSelectDirection: (nodeId: string) => void;
  onSelectProgress: (nodeId: string, recordId: string) => void;
  onToggleDirection: (nodeId: string) => void;
  onExpandAll: () => void;
  onCollapseAll: () => void;
  onFork: (node: DreamDirectionNode, direction: string) => void;
  onRefresh: () => void;
}) {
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
      <ThemedDirectionGraphEdgeOverlay
        graph={graph}
        transform={transform}
        fittedContent={fittedContent}
        viewport={viewport}
        uniProps={paletteMapping}
      />
    );
  }, [graph]);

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
        <Text style={styles.graphHeaderText}>
          {t("dreamEvolution.directionCount", {
            count: snapshot.pagination.total_nodes,
          })}
        </Text>
        <View style={styles.graphHeaderActions}>
          <Button
            size="xs"
            variant="ghost"
            leftIcon={expandedNodeIds.size > 0 ? ChevronUp : ChevronDown}
            onPress={expandedNodeIds.size > 0 ? onCollapseAll : onExpandAll}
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
        initialScale={1}
        maxScale={Number.POSITIVE_INFINITY}
        minScale={0.35}
        renderOverlay={renderGraphOverlay}
        showResetControl
        showZoomControls={false}
        style={styles.graphViewport}
        testID="dream-direction-evolution-graph"
      >
        <ThemedGraphSvg
          graph={graph}
          showBackground={!isWeb}
          showEdges={!isWeb}
          t={t}
          uniProps={paletteMapping}
        />
        <DirectionNodeTargets
          graph={graph}
          t={t}
          onSelectDirection={onSelectDirection}
          onSelectProgress={onSelectProgress}
          onToggleDirection={onToggleDirection}
        />
      </ZoomableViewport>
    </View>
  );

  let detailContent: ReactNode;
  if (selectedProgress && selectedDirection) {
    detailContent = (
      <ProgressDetail node={selectedDirection} event={selectedProgress} locale={locale} t={t} />
    );
  } else if (selectedDirection) {
    detailContent = (
      <DirectionDetail
        key={selectedDirection.node_id}
        node={selectedDirection}
        locale={locale}
        projectName={projectName}
        forkSupported={forkSupported}
        forkProgressSupported={forkProgressSupported}
        forking={forking}
        forkError={forkError}
        t={t}
        onFork={onFork}
      />
    );
  } else {
    detailContent = (
      <View style={styles.emptyDetail}>
        <Text style={styles.detailTitle}>{t("dreamEvolution.selectDirectionHint")}</Text>
        <Text style={styles.mutedText}>{snapshot.history_note}</Text>
      </View>
    );
  }

  const detail = (
    <View style={wide ? styles.detailCard : styles.detailCardNarrow}>
      <ScrollView contentContainerStyle={styles.detailScrollContent} showsVerticalScrollIndicator>
        {detailContent}
      </ScrollView>
    </View>
  );

  if (wide) {
    return (
      <View style={styles.bodyWide}>
        {graphCard}
        {detail}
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
  const { serverId, workspaceId, target, openAgentTab } = usePaneContext();
  const client = useHostRuntimeClient(serverId);
  const supported = useHostFeature(serverId, "dreamEvolutionDirection");
  const forkSupported = useHostFeature(serverId, "dreamEvolutionFork");
  const forkProgressSupported = useHostFeature(serverId, "dreamEvolutionForkProgress");
  const workspace = useWorkspace(serverId, workspaceId);
  const projectName = workspace?.projectDisplayName.trim() || "Paseo";
  const [selectedDirectionId, setSelectedDirectionId] = useState<string | null>(null);
  const [selectedProgressId, setSelectedProgressId] = useState<string | null>(null);
  const [expandedNodeIds, setExpandedNodeIds] = useState<Set<string>>(new Set());
  const [containerWidth, setContainerWidth] = useState(0);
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
    setSelectedDirectionId(nodeId || null);
    setSelectedProgressId(null);
  }, []);
  const handleSelectProgress = useCallback((nodeId: string, recordId: string) => {
    setForkError(null);
    setSelectedDirectionId(nodeId);
    setSelectedProgressId(recordId);
  }, []);
  const handleToggleDirection = useCallback((nodeId: string) => {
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
  const handleFork = useCallback(
    async (node: DreamDirectionNode, direction: string) => {
      const useProgressFork = forkProgressSupported && Boolean(node.fork_progress_id);
      if (!client || (!useProgressFork && !node.fork_node_id)) {
        setForkError(
          t("dreamEvolution.forkUnavailable", { error: t("dreamEvolution.forkNoAnchor") }),
        );
        return;
      }
      if (useProgressFork && !direction.trim()) {
        setForkError(t("dreamEvolution.forkDirectionRequired"));
        return;
      }
      setForkError(null);
      setForking(true);
      try {
        const result = await client.forkDreamEvolution({
          workspaceId,
          agentId: target.agentId,
          ...(useProgressFork
            ? { direction: direction.trim(), progressId: node.fork_progress_id }
            : { nodeId: node.fork_node_id }),
        });
        if (result.error) throw new Error(result.error);
        if (!result.fork) throw new Error(t("dreamEvolution.forkFailed"));
        openAgentTab?.(result.fork.new_agent_id);
        await query.refetch();
      } catch (error) {
        setForkError(toErrorMessage(error) || t("dreamEvolution.forkFailed"));
      } finally {
        setForking(false);
      }
    },
    [client, forkProgressSupported, openAgentTab, query, t, target.agentId, workspaceId],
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
          size="xs"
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
        projectName={projectName}
        forkSupported={forkSupported}
        forkProgressSupported={forkProgressSupported}
        forking={forking}
        forkError={forkError}
        t={t}
        onSelectDirection={handleSelectDirection}
        onSelectProgress={handleSelectProgress}
        onToggleDirection={handleToggleDirection}
        onExpandAll={handleExpandAll}
        onCollapseAll={handleCollapseAll}
        onFork={handleFork}
        onRefresh={handleRefresh}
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
    gap: theme.spacing[3],
    padding: theme.spacing[3],
    minHeight: 0,
  },
  bodyNarrow: { padding: theme.spacing[3], gap: theme.spacing[3] },
  graphCard: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    overflow: "hidden",
    backgroundColor: theme.colors.surface0,
  },
  graphCardNarrow: { flex: 0, height: 520, minHeight: 520 },
  graphHeader: {
    minHeight: 38,
    paddingHorizontal: theme.spacing[3],
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  graphHeaderText: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  graphHeaderActions: { flexDirection: "row", alignItems: "center" },
  graphViewport: { flex: 1 },
  detailCard: {
    width: 370,
    minWidth: 300,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    overflow: "hidden",
    backgroundColor: theme.colors.surface1,
  },
  detailCardNarrow: {
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface1,
  },
  detailScrollContent: { padding: theme.spacing[4] },
  detailContent: { gap: theme.spacing[3] },
  detailEyebrow: {
    color: theme.colors.accent,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  badgeRow: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[1] },
  detailTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
    fontWeight: theme.fontWeight.medium,
  },
  detailStatement: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 19,
  },
  infoGrid: { gap: theme.spacing[2] },
  infoRow: {
    gap: theme.spacing[1],
    padding: theme.spacing[3],
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface0,
  },
  infoLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    textTransform: "uppercase",
  },
  infoValue: { color: theme.colors.foreground, fontSize: theme.fontSize.sm, lineHeight: 19 },
  evidenceSection: { gap: theme.spacing[2] },
  progressSection: { gap: theme.spacing[2] },
  sectionTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  evidence: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm, lineHeight: 19 },
  mutedText: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm, lineHeight: 19 },
  progressRow: {
    gap: 2,
    padding: theme.spacing[2],
    borderLeftWidth: 2,
    borderLeftColor: theme.colors.accent,
    backgroundColor: theme.colors.surface0,
  },
  progressRound: {
    color: theme.colors.accent,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  progressSummary: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  forkSection: {
    gap: theme.spacing[2],
    paddingTop: theme.spacing[3],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  forkHint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm, lineHeight: 19 },
  forkField: { gap: theme.spacing[1] },
  forkLabel: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  forkInput: {
    minHeight: 84,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    textAlignVertical: "top",
  },
  forkPlaceholder: { color: theme.colors.foregroundMuted },
  forkUnavailable: {
    color: theme.colors.statusWarning,
    fontSize: theme.fontSize.sm,
    lineHeight: 19,
  },
  forkError: { color: theme.colors.statusDanger, fontSize: theme.fontSize.sm, lineHeight: 19 },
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
