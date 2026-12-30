import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import AlertTriangle from "lucide-react-native/icons/triangle-alert";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import CircleDot from "lucide-react-native/icons/circle-dot";
import GitBranch from "lucide-react-native/icons/git-branch";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Sparkles from "lucide-react-native/icons/sparkles";
import { ActivityIndicator, ScrollView, Text, View, type LayoutChangeEvent } from "react-native";
import Svg, { Circle, Defs, G, Marker, Path, Rect, Text as SvgText, TSpan } from "react-native-svg";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type {
  DreamEvolutionNode,
  DreamEvolutionSnapshot,
} from "@getpaseo/protocol/dream-evolution";
import { Button } from "@/components/ui/button";
import { CanvasPressTarget } from "@/components/ui/canvas-press-target";
import { StatusBadge, type StatusBadgeVariant } from "@/components/ui/status-badge";
import { Switch } from "@/components/ui/switch";
import { ZoomableViewport } from "@/components/zoomable-viewport";
import { useFetchQuery } from "@/data/query";
import {
  buildDreamEvolutionGraph,
  decisionLabelKey,
  decisionTone,
  type DreamEvolutionGraph,
  type DreamEvolutionGraphNode,
  type DreamEvolutionTone,
} from "@/dream-evolution/model";
import { usePaneContext } from "@/panels/pane-context";
import { DreamDirectionEvolutionPanel } from "@/panels/dream-direction-evolution-panel";
import { definePanel, type PanelPresentation } from "@/panels/panel-registry";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useWorkspace } from "@/stores/session-store-hooks";
import type { Theme } from "@/styles/theme";
import { toErrorMessage } from "@/utils/error-messages";

const WIDE_GRAPH_FIT = { padding: 26 } as const;
const NARROW_GRAPH_FIT = { padding: 18 } as const;

const ThemedGitBranch = withUnistyles(GitBranch);
const ThemedSparkles = withUnistyles(Sparkles);

const dreamEvolutionPanelPresentation = {
  label: (t) => t("dreamEvolution.tabLabel"),
  subtitle: (t) => t("dreamEvolution.tabSubtitle"),
  tooltip: (t) => t("dreamEvolution.tabTooltip"),
  icon: ThemedGitBranch,
} satisfies PanelPresentation;

interface GraphPalette {
  background: string;
  lane: string;
  laneStroke: string;
  node: string;
  nodeContext: string;
  nodeStroke: string;
  selected: string;
  text: string;
  muted: string;
  extraMuted: string;
  edge: string;
  edgeDimmed: string;
  accent: string;
  success: string;
  warning: string;
  danger: string;
}

const graphPaletteMapping = (theme: Theme): { palette: GraphPalette } => ({
  palette: {
    background: theme.colors.surface0,
    lane: theme.colors.surface1,
    laneStroke: theme.colors.border,
    node: theme.colors.surface2,
    nodeContext: theme.colors.surface1,
    nodeStroke: theme.colors.border,
    selected: theme.colors.accent,
    text: theme.colors.foreground,
    muted: theme.colors.foregroundMuted,
    extraMuted: theme.colors.foregroundExtraMuted,
    edge: theme.colors.foregroundExtraMuted,
    edgeDimmed: theme.colors.border,
    accent: theme.colors.accent,
    success: theme.colors.statusSuccess,
    warning: theme.colors.statusWarning,
    danger: theme.colors.statusDanger,
  },
});

function toneColor(tone: DreamEvolutionTone, palette: GraphPalette): string {
  if (tone === "success") return palette.success;
  if (tone === "warning") return palette.warning;
  if (tone === "danger") return palette.danger;
  if (tone === "accent") return palette.accent;
  return palette.muted;
}

function toneBadgeVariant(tone: DreamEvolutionTone): StatusBadgeVariant {
  if (tone === "success") return "success";
  if (tone === "warning") return "warning";
  if (tone === "danger") return "error";
  return "muted";
}

function decisionLabel(t: (key: string) => string, decision: string): string {
  const key = decisionLabelKey(decision);
  return key ? t(key) : decision || "—";
}

function branchLabel(branchId: string): string {
  const parts = branchId.split(/[:/]/).filter(Boolean);
  return parts.at(-1) ?? branchId;
}

interface DreamEvolutionGraphNodeProps {
  item: DreamEvolutionGraphNode;
  palette: GraphPalette;
  t: (key: string, options?: Record<string, unknown>) => string;
}

function DreamEvolutionGraphNode({ item, palette, t }: DreamEvolutionGraphNodeProps) {
  const accent = toneColor(item.tone, palette);
  const cardFill = item.dimmed ? palette.nodeContext : palette.node;
  return (
    <G>
      <Rect
        x={item.x}
        y={item.y}
        width={item.width}
        height={item.height}
        rx={18}
        fill={cardFill}
        stroke={item.selected ? palette.selected : palette.nodeStroke}
        strokeWidth={item.selected ? 2.4 : 1}
        opacity={item.dimmed ? 0.55 : 1}
        vectorEffect="non-scaling-stroke"
      />
      <Rect
        x={item.x}
        y={item.y + 18}
        width={4}
        height={item.height - 36}
        rx={2}
        fill={accent}
        opacity={item.dimmed ? 0.55 : 1}
      />
      <Circle cx={item.x + 24} cy={item.y + 24} r={4.5} fill={accent} />
      <SvgText
        x={item.x + 36}
        y={item.y + 28}
        fill={palette.muted}
        fontSize={11}
        fontWeight="600"
        letterSpacing={0.6}
      >
        #{item.node.round}
      </SvgText>
      <SvgText
        x={item.x + item.width - 16}
        y={item.y + 28}
        fill={accent}
        fontSize={10.5}
        fontWeight="600"
        textAnchor="end"
      >
        {decisionLabel(t, item.node.decision)}
      </SvgText>
      <SvgText x={item.x + 18} y={item.y + 56} fill={palette.text} fontSize={13}>
        {item.summaryLines.map((line, lineIndex) => (
          <TSpan key={line} x={item.x + 18} dy={lineIndex === 0 ? 0 : 18}>
            {line}
          </TSpan>
        ))}
      </SvgText>
      <SvgText x={item.x + 18} y={item.y + item.height - 28} fill={palette.muted} fontSize={10.5}>
        {t("dreamEvolution.progress")}: {item.node.progress || "—"}
      </SvgText>
      <SvgText
        x={item.x + item.width - 18}
        y={item.y + item.height - 28}
        fill={palette.extraMuted}
        fontSize={10.5}
        textAnchor="end"
      >
        {item.node.to_status || item.node.phase}
      </SvgText>
    </G>
  );
}

interface EvolutionGraphSvgProps {
  graph: DreamEvolutionGraph;
  palette: GraphPalette;
  t: (key: string, options?: Record<string, unknown>) => string;
}

function EvolutionGraphSvg({ graph, palette, t }: EvolutionGraphSvgProps) {
  return (
    <Svg
      width="100%"
      height="100%"
      viewBox={`0 0 ${graph.contentSize.width} ${graph.contentSize.height}`}
      accessibilityRole="image"
      accessibilityLabel={t("dreamEvolution.graphLabel")}
    >
      <Defs>
        <Marker
          id="dream-evolution-arrow"
          viewBox="0 0 10 10"
          refX={9}
          refY={5}
          markerWidth={6}
          markerHeight={6}
          orient="auto-start-reverse"
        >
          <Path d="M 0 0 L 10 5 L 0 10 z" fill={palette.edge} />
        </Marker>
      </Defs>
      <Rect
        x={0}
        y={0}
        width={graph.contentSize.width}
        height={graph.contentSize.height}
        fill={palette.background}
      />
      {graph.branches.map((branch, index) => (
        <G key={branch.id}>
          <Rect
            x={36}
            y={branch.y}
            width={graph.contentSize.width - 72}
            height={branch.height}
            rx={22}
            fill={palette.lane}
            stroke={palette.laneStroke}
            strokeOpacity={0.55}
            vectorEffect="non-scaling-stroke"
          />
          <SvgText
            x={58}
            y={branch.y + 26}
            fill={palette.muted}
            fontSize={12}
            fontWeight="600"
            letterSpacing={1.2}
          >
            {t("dreamEvolution.branch")} {index + 1} · {branchLabel(branch.id)}
          </SvgText>
        </G>
      ))}
      {graph.edges.map((edge) => (
        <Path
          key={edge.id}
          d={edge.path}
          fill="none"
          stroke={edge.dimmed ? palette.edgeDimmed : palette.edge}
          strokeWidth={edge.dimmed ? 1 : 1.7}
          strokeOpacity={edge.dimmed ? 0.35 : 0.9}
          markerEnd="url(#dream-evolution-arrow)"
          vectorEffect="non-scaling-stroke"
        />
      ))}
      {graph.nodes.map((item) => (
        <DreamEvolutionGraphNode key={item.id} item={item} palette={palette} t={t} />
      ))}
    </Svg>
  );
}

const ThemedEvolutionGraphSvg = withUnistyles(EvolutionGraphSvg);

function formatDateTime(value: string, locale: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function alignmentLabel(value: boolean | null, t: (key: string) => string): string {
  if (value === null) return t("dreamEvolution.unknown");
  return value ? t("dreamEvolution.aligned") : t("dreamEvolution.misaligned");
}

function InfoSection({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.infoSection}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={styles.infoValue}>{value || "—"}</Text>
    </View>
  );
}

function NodeDetail({
  node,
  locale,
  t,
  projectName,
  forkSupported,
  forking,
  forkError,
  onForkNode,
}: {
  node: DreamEvolutionNode;
  locale: string;
  t: (key: string, options?: Record<string, unknown>) => string;
  projectName: string;
  forkSupported: boolean;
  forking: boolean;
  forkError: string | null;
  onForkNode: (nodeId: string) => void;
}) {
  const tone = decisionTone(node.decision);
  const handleFork = useCallback(() => onForkNode(node.node_id), [node.node_id, onForkNode]);
  return (
    <View style={styles.detailContent}>
      <View style={styles.detailTopline}>
        <StatusBadge
          label={t("dreamEvolution.round", { round: node.round })}
          variant="muted"
          size="xs"
        />
        <StatusBadge
          label={decisionLabel(t, node.decision)}
          variant={toneBadgeVariant(tone)}
          size="xs"
        />
        {node.is_context ? (
          <StatusBadge label={t("dreamEvolution.context")} variant="muted" size="xs" />
        ) : null}
      </View>
      <Text style={styles.detailTitle}>{node.summary}</Text>
      <Text style={styles.detailMeta}>
        {node.source} · {formatDateTime(node.occurred_at, locale)}
      </Text>

      <View style={styles.detailGrid}>
        <InfoSection label={t("dreamEvolution.direction")} value={node.direction} />
        <InfoSection label={t("dreamEvolution.goalGap")} value={node.goal_gap} />
        <InfoSection
          label={t("dreamEvolution.alignment")}
          value={alignmentLabel(node.direction_aligned, t)}
        />
        <InfoSection label={t("dreamEvolution.progress")} value={node.progress} />
        <InfoSection
          label={t("dreamEvolution.statusChange")}
          value={`${node.from_status || t("dreamEvolution.unknown")} → ${node.to_status || t("dreamEvolution.unknown")}`}
        />
        <InfoSection label={t("dreamEvolution.nextAction")} value={node.next_action} />
        <InfoSection label={t("dreamEvolution.blockedReason")} value={node.blocked_reason} />
      </View>

      <View style={styles.detailSection}>
        <Text style={styles.detailSectionTitle}>{t("dreamEvolution.evidence")}</Text>
        {node.evidence.length > 0 ? (
          node.evidence.map((item) => (
            <View key={item} style={styles.evidenceRow}>
              <CircleDot size={13} color={styles.evidenceIcon.color} />
              <Text style={styles.evidenceText}>{item}</Text>
            </View>
          ))
        ) : (
          <Text style={styles.emptyDetailText}>{t("dreamEvolution.noEvidence")}</Text>
        )}
      </View>

      <View style={styles.detailSection}>
        <Text style={styles.detailSectionTitle}>{t("dreamEvolution.events")}</Text>
        {node.events.length > 0 ? (
          node.events.map((event) => (
            <View key={event.record_id} style={styles.eventRow}>
              <View style={styles.eventRail}>
                <View style={styles.eventDot} />
                <View style={styles.eventLine} />
              </View>
              <View style={styles.eventBody}>
                <Text style={styles.eventTitle}>{event.phase}</Text>
                <Text style={styles.eventSummary}>{event.summary || "—"}</Text>
                <Text style={styles.eventTime}>{formatDateTime(event.occurred_at, locale)}</Text>
              </View>
            </View>
          ))
        ) : (
          <Text style={styles.emptyDetailText}>{t("dreamEvolution.noEvents")}</Text>
        )}
      </View>

      {forkSupported ? (
        <View style={styles.forkSection}>
          {node.forkable ? (
            <>
              <Button
                size="md"
                variant="outline"
                accessibilityLabel={t("dreamEvolution.forkInWorkspace", { project: projectName })}
                loading={forking}
                disabled={forking}
                onPress={handleFork}
                testID="dream-evolution-fork"
              >
                {t("dreamEvolution.forkInWorkspace", { project: projectName })}
              </Button>
              <Text style={styles.forkHint}>{t("dreamEvolution.forkHint")}</Text>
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

function TaskOverview({
  snapshot,
  t,
}: {
  snapshot: DreamEvolutionSnapshot;
  t: (key: string, options?: Record<string, unknown>) => string;
}) {
  return (
    <View style={styles.detailContent}>
      <View style={styles.detailTopline}>
        <StatusBadge label={snapshot.task.status} variant="muted" size="xs" />
        <StatusBadge
          label={t("dreamEvolution.round", { round: snapshot.task.current_round })}
          variant="muted"
          size="xs"
        />
      </View>
      <Text style={styles.detailTitle}>{snapshot.task.title}</Text>
      <Text style={styles.detailMeta}>{t("dreamEvolution.selectNodeHint")}</Text>
      <View style={styles.detailGrid}>
        <InfoSection label={t("dreamEvolution.goal")} value={snapshot.task.goal} />
        <InfoSection label={t("dreamEvolution.direction")} value={snapshot.task.direction} />
      </View>
    </View>
  );
}

function GraphLegend({ t }: { t: (key: string) => string }) {
  const items: Array<{ key: string; tone: DreamEvolutionTone }> = [
    { key: "continue", tone: "accent" },
    { key: "switchDirection", tone: "warning" },
    { key: "deliver", tone: "success" },
    { key: "requestHuman", tone: "warning" },
  ];
  return (
    <View style={styles.legend}>
      {items.map((item) => {
        let dotStyle = styles.legendAccent;
        if (item.tone === "success") dotStyle = styles.legendSuccess;
        if (item.tone === "warning") dotStyle = styles.legendWarning;
        if (item.tone === "danger") dotStyle = styles.legendDanger;
        return (
          <View key={item.key} style={styles.legendItem}>
            <View style={[styles.legendDot, dotStyle]} />
            <Text style={styles.legendText}>{t(`dreamEvolution.decision.${item.key}`)}</Text>
          </View>
        );
      })}
    </View>
  );
}

interface DreamEvolutionNodeTargetProps {
  item: DreamEvolutionGraphNode;
  graph: DreamEvolutionGraph;
  layerWidth: number;
  layerHeight: number;
  t: (key: string, options?: Record<string, unknown>) => string;
  onSelectNode: (nodeId: string) => void;
}

function DreamEvolutionNodeTarget({
  item,
  graph,
  layerWidth,
  layerHeight,
  t,
  onSelectNode,
}: DreamEvolutionNodeTargetProps) {
  const handlePress = useCallback(() => onSelectNode(item.id), [item.id, onSelectNode]);
  const hitTargetStyle = useMemo(
    () => [
      styles.nodeHitTarget,
      {
        left: (item.x / graph.contentSize.width) * layerWidth,
        top: (item.y / graph.contentSize.height) * layerHeight,
        width: (item.width / graph.contentSize.width) * layerWidth,
        height: (item.height / graph.contentSize.height) * layerHeight,
      },
    ],
    [
      graph.contentSize.height,
      graph.contentSize.width,
      item.height,
      item.width,
      item.x,
      item.y,
      layerHeight,
      layerWidth,
    ],
  );
  const resolveHitTargetStyle = useCallback(() => hitTargetStyle, [hitTargetStyle]);
  return (
    <CanvasPressTarget
      accessibilityLabel={t("dreamEvolution.nodeAccessibility", {
        round: item.node.round,
        summary: item.node.summary,
      })}
      onPress={handlePress}
      style={resolveHitTargetStyle}
      testID={`dream-evolution-node-${item.node.round}-${item.id.slice(-8)}`}
    />
  );
}

function DreamEvolutionNodeTargets({
  graph,
  t,
  onSelectNode,
}: {
  graph: DreamEvolutionGraph;
  t: (key: string, options?: Record<string, unknown>) => string;
  onSelectNode: (nodeId: string) => void;
}) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width > 0 && height > 0) setSize({ width, height });
  }, []);
  return (
    <View onLayout={handleLayout} pointerEvents="box-none" style={styles.nodeHitLayer}>
      {size.width > 0 && size.height > 0
        ? graph.nodes.map((item) => (
            <DreamEvolutionNodeTarget
              key={item.id}
              item={item}
              graph={graph}
              layerWidth={size.width}
              layerHeight={size.height}
              t={t}
              onSelectNode={onSelectNode}
            />
          ))
        : null}
    </View>
  );
}

function GraphBranchBadge({
  graph,
  t,
}: {
  graph: DreamEvolutionGraph;
  t: (key: string) => string;
}) {
  const branch = graph.branches[0];
  if (!branch) return null;
  return (
    <View pointerEvents="none" style={styles.graphBadge}>
      <Text style={styles.graphBadgeText}>
        {t("dreamEvolution.branch")} 1 · {branchLabel(branch.id)}
      </Text>
    </View>
  );
}

function resolveNarrowInitialScale(containerWidth: number): number {
  return containerWidth > 0 && containerWidth < 520 ? 4.5 : 2.2;
}

interface DreamEvolutionBodyProps {
  t: (key: string, options?: Record<string, unknown>) => string;
  snapshot: DreamEvolutionSnapshot | null;
  graph: DreamEvolutionGraph | null;
  loading: boolean;
  error: string | null;
  wide: boolean;
  narrowInitialScale: number;
  selectedNode: DreamEvolutionNode | null;
  locale: string;
  projectName: string;
  forkSupported: boolean;
  forkingNodeId: string | null;
  forkError: string | null;
  onSelectNode: (nodeId: string) => void;
  onForkNode: (nodeId: string) => void;
  onRefresh: () => void;
}

function DreamEvolutionBody({
  t,
  snapshot,
  graph,
  loading,
  error,
  wide,
  narrowInitialScale,
  selectedNode,
  locale,
  projectName,
  forkSupported,
  forkingNodeId,
  forkError,
  onSelectNode,
  onForkNode,
  onRefresh,
}: DreamEvolutionBodyProps): ReactNode {
  if (loading) {
    return (
      <View style={styles.centeredState}>
        <ActivityIndicator color={styles.spinner.color} />
        <Text style={styles.stateDescription}>{t("dreamEvolution.loading")}</Text>
      </View>
    );
  }

  if (error) {
    return (
      <View style={styles.centeredState}>
        <AlertTriangle size={24} color={styles.dangerIcon.color} />
        <Text style={styles.stateTitle}>{t("dreamEvolution.loadFailed")}</Text>
        <Text style={styles.stateDescription}>{error}</Text>
        <Button size="sm" variant="outline" onPress={onRefresh}>
          {t("dreamEvolution.retry")}
        </Button>
      </View>
    );
  }

  if (!snapshot || !graph) {
    return (
      <View style={styles.centeredState}>
        <GitBranch size={26} color={styles.mutedIcon.color} />
        <Text style={styles.stateTitle}>{t("dreamEvolution.emptyTitle")}</Text>
        <Text style={styles.stateDescription}>{t("dreamEvolution.emptyDescription")}</Text>
      </View>
    );
  }

  if (wide) {
    return (
      <View style={[styles.body, styles.bodyWide]}>
        <View style={styles.graphCard}>
          <GraphBranchBadge graph={graph} t={t} />
          <ZoomableViewport
            accessibilityLabel={t("dreamEvolution.graphLabel")}
            contentSize={graph.contentSize}
            fit={WIDE_GRAPH_FIT}
            initialScale={2.6}
            maxScale={4.5}
            minScale={0.35}
            showResetControl
            showZoomControls={false}
            style={styles.graphViewport}
            testID="dream-evolution-graph"
          >
            <ThemedEvolutionGraphSvg graph={graph} t={t} uniProps={graphPaletteMapping} />
            <DreamEvolutionNodeTargets graph={graph} t={t} onSelectNode={onSelectNode} />
          </ZoomableViewport>
        </View>
        <View style={styles.detailCard}>
          <ScrollView
            contentContainerStyle={styles.detailScrollContent}
            showsVerticalScrollIndicator
          >
            {selectedNode ? (
              <NodeDetail
                node={selectedNode}
                locale={locale}
                t={t}
                projectName={projectName}
                forkSupported={forkSupported}
                forking={forkingNodeId === selectedNode.node_id}
                forkError={forkError}
                onForkNode={onForkNode}
              />
            ) : (
              <TaskOverview snapshot={snapshot} t={t} />
            )}
          </ScrollView>
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.body, styles.bodyNarrow]}>
      <ScrollView
        contentContainerStyle={styles.narrowContent}
        nestedScrollEnabled
        showsVerticalScrollIndicator
      >
        <View style={[styles.graphCard, styles.narrowGraphCard]}>
          <GraphBranchBadge graph={graph} t={t} />
          <ZoomableViewport
            accessibilityLabel={t("dreamEvolution.graphLabel")}
            contentSize={graph.contentSize}
            fit={NARROW_GRAPH_FIT}
            initialScale={narrowInitialScale}
            maxScale={6}
            minScale={0.35}
            showResetControl
            showZoomControls={false}
            style={styles.graphViewport}
            testID="dream-evolution-graph"
          >
            <ThemedEvolutionGraphSvg graph={graph} t={t} uniProps={graphPaletteMapping} />
            <DreamEvolutionNodeTargets graph={graph} t={t} onSelectNode={onSelectNode} />
          </ZoomableViewport>
        </View>
        <View style={styles.detailCardNarrow}>
          {selectedNode ? (
            <NodeDetail
              node={selectedNode}
              locale={locale}
              t={t}
              projectName={projectName}
              forkSupported={forkSupported}
              forking={forkingNodeId === selectedNode.node_id}
              forkError={forkError}
              onForkNode={onForkNode}
            />
          ) : (
            <TaskOverview snapshot={snapshot} t={t} />
          )}
        </View>
      </ScrollView>
    </View>
  );
}

function useDreamProjectName(serverId: string, workspaceId: string): string {
  const { t } = useTranslation();
  return (
    useWorkspace(serverId, workspaceId)?.projectDisplayName?.trim() || t("sidebar.help.appName")
  );
}

function LegacyDreamEvolutionPanel() {
  const { t, i18n } = useTranslation();
  const {
    workspace: { serverId, workspaceId },
    target,
    openAgentTab,
  } = usePaneContext();
  const client = useHostRuntimeClient(serverId);
  const supported = useHostFeature(serverId, "dreamEvolution");
  const forkSupported = useHostFeature(serverId, "dreamEvolutionFork");
  const projectName = useDreamProjectName(serverId, workspaceId);
  const [page, setPage] = useState(0);
  const [includeHeartbeats, setIncludeHeartbeats] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [forkingNodeId, setForkingNodeId] = useState<string | null>(null);
  const [forkError, setForkError] = useState<string | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const wide = containerWidth >= 840;
  const compactToolbar = containerWidth > 0 && containerWidth < 520;
  const nextChevron = useMemo(() => <ChevronRight size={14} color={styles.mutedIcon.color} />, []);

  if (target.kind !== "dream_evolution") {
    throw new Error("DreamEvolutionPanel requires a dream_evolution target");
  }

  const query = useFetchQuery({
    queryKey: ["dream-evolution", serverId, workspaceId, target.agentId, page, includeHeartbeats],
    queryFn: async () => {
      if (!client) throw new Error(t("dreamEvolution.hostOffline"));
      const result = await client.getDreamEvolution({
        workspaceId,
        agentId: target.agentId,
        page,
        pageSize: 24,
        includeHeartbeats,
      });
      if (result.error) throw new Error(result.error);
      if (!result.snapshot) throw new Error(t("dreamEvolution.taskMissing"));
      return result.snapshot;
    },
    enabled: Boolean(client && supported && workspaceId),
    dataShape: "value",
    staleTimeMs: 5_000,
  });
  const snapshot = query.data ?? null;
  const graph = useMemo(
    () => (snapshot ? buildDreamEvolutionGraph(snapshot, { selectedNodeId }) : null),
    [selectedNodeId, snapshot],
  );
  const allNodes = useMemo(
    () => (snapshot ? [...snapshot.context_nodes, ...snapshot.nodes] : []),
    [snapshot],
  );
  const selectedNode = useMemo(
    () => allNodes.find((node) => node.node_id === selectedNodeId) ?? null,
    [allNodes, selectedNodeId],
  );

  useEffect(() => {
    if (!snapshot) return;
    if (selectedNodeId && allNodes.some((node) => node.node_id === selectedNodeId)) return;
    const latestJudged = [...snapshot.nodes].toReversed().find((node) => node.phase === "judged");
    setSelectedNodeId(
      latestJudged?.node_id ??
        snapshot.nodes.at(-1)?.node_id ??
        snapshot.context_nodes.at(-1)?.node_id ??
        null,
    );
  }, [allNodes, selectedNodeId, snapshot]);

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const nextWidth = event.nativeEvent.layout.width;
    if (nextWidth > 0) setContainerWidth(nextWidth);
  }, []);
  const handleSelectNode = useCallback((nodeId: string) => {
    setForkError(null);
    setSelectedNodeId(nodeId);
  }, []);
  const handleForkNode = useCallback(
    async (nodeId: string) => {
      if (!client) {
        setForkError(t("dreamEvolution.hostOffline"));
        return;
      }
      setForkError(null);
      setForkingNodeId(nodeId);
      try {
        const result = await client.forkDreamEvolution({
          workspaceId,
          agentId: target.agentId,
          nodeId,
        });
        if (result.error) throw new Error(result.error);
        if (!result.fork) throw new Error(t("dreamEvolution.forkFailed"));
        openAgentTab?.(result.fork.new_agent_id);
        await query.refetch();
      } catch (error) {
        setForkError(toErrorMessage(error) || t("dreamEvolution.forkFailed"));
      } finally {
        setForkingNodeId(null);
      }
    },
    [client, openAgentTab, query, t, target.agentId, workspaceId],
  );
  const handleLatest = useCallback(() => setPage(0), []);
  const handleNewer = useCallback(() => setPage((current) => Math.max(0, current - 1)), []);
  const handleOlder = useCallback(
    () =>
      setPage((current) =>
        snapshot
          ? Math.min(Math.max(0, snapshot.pagination.total_pages - 1), current + 1)
          : current,
      ),
    [snapshot],
  );
  const handleEarliest = useCallback(
    () => setPage(snapshot ? Math.max(0, snapshot.pagination.total_pages - 1) : 0),
    [snapshot],
  );
  const handleRefresh = useCallback(() => void query.refetch(), [query]);
  const handleHeartbeats = useCallback((value: boolean) => {
    setPage(0);
    setSelectedNodeId(null);
    setIncludeHeartbeats(value);
  }, []);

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
        <View style={styles.headerTitleBlock}>
          <View style={styles.eyebrowRow}>
            <ThemedSparkles size={15} uniProps={accentIconMapping} />
            <Text style={styles.eyebrow}>{t("dreamEvolution.eyebrow")}</Text>
          </View>
          <Text style={styles.title} numberOfLines={2}>
            {snapshot?.task.title ?? t("dreamEvolution.tabLabel")}
          </Text>
          {snapshot ? (
            <Text style={styles.subtitle} numberOfLines={2}>
              {snapshot.task.goal}
            </Text>
          ) : null}
        </View>
        <View style={styles.headerActions}>
          <Button
            size="sm"
            variant="ghost"
            leftIcon={RefreshCw}
            disabled={query.isFetching}
            onPress={handleRefresh}
            testID="dream-evolution-refresh"
          >
            {t("dreamEvolution.refresh")}
          </Button>
        </View>
      </View>

      <View style={[styles.toolbar, compactToolbar && styles.toolbarCompact]}>
        <View style={styles.toolbarGroup}>
          <Switch
            value={includeHeartbeats}
            onValueChange={handleHeartbeats}
            accessibilityLabel={t("dreamEvolution.includeHeartbeats")}
            testID="dream-evolution-heartbeats"
          />
          <Text style={styles.toolbarLabel}>{t("dreamEvolution.includeHeartbeats")}</Text>
        </View>
        {compactToolbar ? null : <GraphLegend t={t} />}
        {snapshot ? (
          <View style={[styles.pagination, compactToolbar && styles.paginationCompact]}>
            {compactToolbar ? null : (
              <Button
                size="sm"
                variant="ghost"
                leftIcon={ChevronLeft}
                disabled={!snapshot.pagination.has_older}
                onPress={handleEarliest}
              >
                {t("dreamEvolution.earliest")}
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              leftIcon={ChevronLeft}
              disabled={!snapshot.pagination.has_older}
              onPress={handleOlder}
            >
              {t("dreamEvolution.older")}
            </Button>
            <Text style={styles.pageInfo}>
              {t("dreamEvolution.pageInfo", {
                start: snapshot.pagination.start,
                end: snapshot.pagination.end,
                total: snapshot.pagination.total_nodes,
              })}
            </Text>
            <Button
              size="sm"
              variant="ghost"
              trailing={nextChevron}
              disabled={!snapshot.pagination.has_newer}
              onPress={handleNewer}
            >
              {t("dreamEvolution.newer")}
            </Button>
            {compactToolbar ? null : (
              <Button
                size="sm"
                variant="ghost"
                trailing={nextChevron}
                disabled={snapshot.pagination.page === 0}
                onPress={handleLatest}
              >
                {t("dreamEvolution.latest")}
              </Button>
            )}
          </View>
        ) : null}
      </View>

      <DreamEvolutionBody
        t={t}
        snapshot={snapshot}
        graph={graph}
        loading={query.isPending && !snapshot}
        error={query.isError ? query.error.message : null}
        wide={wide}
        narrowInitialScale={resolveNarrowInitialScale(containerWidth)}
        selectedNode={selectedNode}
        locale={i18n.language}
        projectName={projectName}
        forkSupported={forkSupported}
        forkingNodeId={forkingNodeId}
        forkError={forkError}
        onSelectNode={handleSelectNode}
        onForkNode={handleForkNode}
        onRefresh={handleRefresh}
      />
    </View>
  );
}

function DreamEvolutionPanel() {
  const {
    workspace: { serverId },
  } = usePaneContext();
  const directionSupported = useHostFeature(serverId, "dreamEvolutionDirection");
  return directionSupported ? <DreamDirectionEvolutionPanel /> : <LegacyDreamEvolutionPanel />;
}

export const dreamEvolutionPanelRegistration = definePanel("dream_evolution", {
  component: DreamEvolutionPanel,
  presentation: dreamEvolutionPanelPresentation,
});

const accentIconMapping = (theme: Theme) => ({ color: theme.colors.accent });
const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    backgroundColor: theme.colors.surface0,
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[4],
    paddingHorizontal: theme.spacing[4],
    paddingTop: theme.spacing[4],
    paddingBottom: theme.spacing[3],
  },
  headerTitleBlock: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  eyebrowRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  eyebrow: {
    color: theme.colors.accent,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    letterSpacing: 1.1,
    textTransform: "uppercase",
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
    fontWeight: theme.fontWeight.medium,
    lineHeight: 24,
  },
  subtitle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 19,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  toolbar: {
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
    paddingBottom: theme.spacing[3],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  toolbarCompact: {
    alignItems: "stretch",
    flexDirection: "column",
  },
  toolbarGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  toolbarLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  legend: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.spacing[2],
    flex: 1,
    minWidth: 220,
  },
  legendItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  legendDot: {
    width: 7,
    height: 7,
    borderRadius: theme.borderRadius.full,
  },
  legendAccent: { backgroundColor: theme.colors.accent },
  legendSuccess: { backgroundColor: theme.colors.statusSuccess },
  legendWarning: { backgroundColor: theme.colors.statusWarning },
  legendDanger: { backgroundColor: theme.colors.statusDanger },
  legendText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  pagination: {
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.spacing[1],
  },
  paginationCompact: {
    width: "100%",
    justifyContent: "space-between",
  },
  pageInfo: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
    paddingHorizontal: theme.spacing[1],
  },
  body: {
    flex: 1,
    minHeight: 0,
  },
  bodyWide: {
    flexDirection: "row",
    gap: theme.spacing[3],
    padding: theme.spacing[3],
  },
  bodyNarrow: {
    flex: 1,
    minHeight: 0,
  },
  narrowContent: {
    padding: theme.spacing[3],
    gap: theme.spacing[3],
  },
  graphCard: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    overflow: "hidden",
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  narrowGraphCard: {
    flex: 0,
    height: 480,
    minHeight: 480,
  },
  graphViewport: {
    flex: 1,
  },
  nodeHitLayer: {
    ...StyleSheet.absoluteFillObject,
  },
  nodeHitTarget: {
    position: "absolute",
    minHeight: 0,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
  },
  graphBadge: {
    minHeight: 36,
    justifyContent: "center",
    paddingHorizontal: theme.spacing[3],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  graphBadgeText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  detailCard: {
    width: 380,
    minWidth: 300,
    minHeight: 0,
    overflow: "hidden",
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  detailCardNarrow: {
    overflow: "hidden",
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  detailScrollContent: {
    padding: theme.spacing[4],
  },
  detailContent: {
    gap: theme.spacing[3],
  },
  detailTopline: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[1],
  },
  detailTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
    lineHeight: 23,
    fontWeight: theme.fontWeight.normal,
  },
  detailMeta: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  detailGrid: {
    gap: theme.spacing[2],
  },
  infoSection: {
    gap: theme.spacing[1],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface0,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  infoLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    letterSpacing: 0.4,
    textTransform: "uppercase",
  },
  infoValue: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    lineHeight: 19,
  },
  detailSection: {
    gap: theme.spacing[2],
    paddingTop: theme.spacing[1],
  },
  detailSectionTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  evidenceRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[2],
  },
  evidenceIcon: {
    color: theme.colors.accent,
  },
  evidenceText: {
    flex: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 19,
  },
  emptyDetailText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  eventRow: {
    flexDirection: "row",
    gap: theme.spacing[2],
  },
  eventRail: {
    width: 10,
    alignItems: "center",
  },
  eventDot: {
    width: 7,
    height: 7,
    marginTop: 4,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.accent,
  },
  eventLine: {
    flex: 1,
    width: 1,
    marginTop: 3,
    backgroundColor: theme.colors.border,
  },
  eventBody: {
    flex: 1,
    gap: 2,
    paddingBottom: theme.spacing[2],
  },
  eventTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  eventSummary: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 17,
  },
  eventTime: {
    color: theme.colors.foregroundExtraMuted,
    fontSize: 10,
  },
  forkSection: {
    gap: theme.spacing[2],
    paddingTop: theme.spacing[3],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  forkHint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 19,
  },
  forkUnavailable: {
    color: theme.colors.statusWarning,
    fontSize: theme.fontSize.sm,
    lineHeight: 19,
  },
  forkError: {
    color: theme.colors.statusDanger,
    fontSize: theme.fontSize.sm,
    lineHeight: 19,
  },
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
  stateDescription: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 20,
    textAlign: "center",
    maxWidth: 420,
  },
  mutedIcon: {
    color: theme.colors.foregroundMuted,
  },
  dangerIcon: {
    color: theme.colors.statusDanger,
  },
  spinner: {
    color: theme.colors.accent,
  },
}));
