import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  ScrollView,
  Text,
  useWindowDimensions,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import CalendarRange from "lucide-react-native/icons/calendar-range";
import RotateCw from "lucide-react-native/icons/rotate-cw";
import type {
  TeamHeatmapDay,
  TeamInsights,
  TeamMemberInsights,
  TeamMetricBucket,
} from "@getpaseo/protocol/team-insights";
import { BackHeader } from "@/components/headers/back-header";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { PressHighlight } from "@/components/ui/press-highlight";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useIsCompactFormFactor } from "@/constants/layout";
import {
  getHostRuntimeStore,
  useHostRuntimeConnectionStatuses,
  useHosts,
} from "@/runtime/host-runtime";
import { useHostFeatureAvailabilityMap } from "@/runtime/host-features";
import { StyleSheet } from "react-native-unistyles";

import { TeamDateRangeSheet } from "./team-date-range-sheet";
import { teamAccentColor } from "./team-accent";
import { TeamPieChart } from "./team-pie-chart";
import {
  buildTeamInsightsRequestForRange,
  classifyTeamHosts,
  createTeamDateRange,
  DEFAULT_TEAM_DATE_RANGE_DAYS,
  describeUnavailableTeamHosts,
  formatTeamDuration,
  formatTeamDateRange,
  formatTeamHostLoadFailure,
  formatTeamHeatmapCellLabel,
  heatLevel,
  listTeamMembers,
  mergeTeamInsightsForHosts,
  parseTeamSessionKey,
  selectTeamMember,
  type TeamDateRange,
} from "./team-screen-model";
import { navigateToAgent } from "@/utils/navigate-to-agent";

const SOURCE_LABELS: Record<string, string> = {
  input: "输入表达",
  agent: "AI 运行/查看",
  thinking: "思考/阅读",
};
const SOURCE_ORDER = ["input", "agent", "thinking"];

function timeComponentLabel(row: TeamMetricBucket): string {
  return SOURCE_LABELS[row.key] ?? row.label;
}

export function TeamScreen({ serverId: _serverId }: { serverId: string }): ReactElement {
  const hosts = useHosts();
  const hostIds = useMemo(() => hosts.map((host) => host.serverId), [hosts]);
  const connectionStatuses = useHostRuntimeConnectionStatuses(hostIds);
  const teamInsightsAvailability = useHostFeatureAvailabilityMap(hostIds, "teamInsights");
  const { width } = useWindowDimensions();
  const isWide = width >= 1100;
  const [range, setRange] = useState<TeamDateRange>(() =>
    createTeamDateRange(DEFAULT_TEAM_DATE_RANGE_DAYS),
  );
  const [datePickerVisible, setDatePickerVisible] = useState(false);
  const [team, setTeam] = useState<TeamInsights | null>(null);
  const [activeMemberId, setActiveMemberId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadTeam = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    const request = buildTeamInsightsRequestForRange({ range });
    try {
      const store = getHostRuntimeStore();
      const classifiedHosts = classifyTeamHosts({
        hosts,
        connectionStatuses,
        featureAvailability: teamInsightsAvailability,
      });
      if (classifiedHosts.ready.length === 0) {
        throw new Error(describeUnavailableTeamHosts(classifiedHosts));
      }
      const results = await Promise.allSettled(
        classifiedHosts.ready.map(async (host) => {
          const hostClient = store.getClient(host.serverId);
          if (!hostClient) throw new Error(`${host.label} 尚未连接`);
          const payload = await hostClient.getDaemonTeamInsights({
            ...request,
            timeout: 5_000,
          });
          return { serverId: host.serverId, label: host.label, team: payload.team };
        }),
      );
      const failures = results.flatMap((result, index) =>
        result.status === "rejected"
          ? [{ label: classifiedHosts.ready[index]?.label ?? "Host", error: result.reason }]
          : [],
      );
      const connectedTeams = results.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      );
      const merged = mergeTeamInsightsForHosts(connectedTeams);
      if (!merged) {
        throw new Error(
          failures.length > 0 ? formatTeamHostLoadFailure(failures) : "团队数据加载失败",
        );
      }
      const warnings: string[] = [];
      if (classifiedHosts.unsupported.length > 0) {
        warnings.push(
          describeUnavailableTeamHosts({
            unsupported: classifiedHosts.unsupported,
            pending: [],
            offline: [],
          }),
        );
      }
      if (classifiedHosts.pending.length > 0) {
        warnings.push(
          describeUnavailableTeamHosts({
            unsupported: [],
            pending: classifiedHosts.pending,
            offline: [],
          }),
        );
      }
      if (failures.length > 0) warnings.push(formatTeamHostLoadFailure(failures));
      setTeam(merged);
      setActiveMemberId((current) => selectTeamMember(merged, current)?.id ?? null);
      setError(warnings.length > 0 ? warnings.join(" ") : null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "团队数据加载失败");
    } finally {
      setIsLoading(false);
    }
  }, [connectionStatuses, hosts, range, teamInsightsAvailability]);

  useEffect(() => {
    void loadTeam();
  }, [loadTeam]);

  const members = useMemo(() => (team ? listTeamMembers(team) : []), [team]);
  const activeMember = useMemo(
    () => (team ? selectTeamMember(team, activeMemberId) : null),
    [activeMemberId, team],
  );
  const handleRefresh = useCallback(() => void loadTeam(), [loadTeam]);
  const handleSessionPress = useCallback((row: TeamMetricBucket) => {
    const target = parseTeamSessionKey(row.key);
    if (target) {
      navigateToAgent(target);
    }
  }, []);
  const openDatePicker = useCallback(() => setDatePickerVisible(true), []);
  const closeDatePicker = useCallback(() => setDatePickerVisible(false), []);
  const headerActions = useMemo(
    () => (
      <Button
        variant="ghost"
        size="sm"
        leftIcon={RotateCw}
        onPress={handleRefresh}
        disabled={isLoading}
        testID="team-refresh"
      >
        刷新
      </Button>
    ),
    [handleRefresh, isLoading],
  );

  let body: ReactElement;
  if (isLoading && !team) {
    body = (
      <View style={styles.centered} testID="team-loading">
        <LoadingSpinner color={styles.spinner.color} />
        <Text style={styles.muted}>正在加载团队数据…</Text>
      </View>
    );
  } else if (error && !team) {
    body = (
      <View style={styles.emptyState} testID="team-error">
        <Text style={styles.emptyTitle}>无法加载团队数据</Text>
        <Text style={styles.muted}>{error}</Text>
        <Button variant="outline" size="sm" onPress={handleRefresh}>
          重试
        </Button>
      </View>
    );
  } else if (team && activeMember) {
    body = (
      <>
        <MemberTabs
          members={members}
          activeMemberId={activeMember.id}
          onSelect={setActiveMemberId}
        />
        {error ? <Text style={styles.inlineError}>{error}</Text> : null}
        <MemberContent member={activeMember} team={team} onSessionPress={handleSessionPress} />
      </>
    );
  } else {
    body = (
      <View style={styles.emptyState}>
        <Text style={styles.emptyTitle}>尚未发现团队成员。</Text>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <BackHeader title="团队管理" rightContent={headerActions} />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        testID="team-screen"
      >
        <View style={styles.content}>
          <View style={[styles.headingRow, !isWide && styles.headingRowCompact]}>
            <View style={styles.headingCopy}>
              <Text style={styles.eyebrow}>千岛湖治理 / 团队管理</Text>
              <Text style={styles.title}>团队管理</Text>
              <Text style={styles.description}>选择成员，查看其个人管理视图</Text>
            </View>
            <View style={[styles.headingActions, !isWide && styles.headingActionsCompact]}>
              <Button
                variant="outline"
                size="sm"
                leftIcon={CalendarRange}
                onPress={openDatePicker}
                style={styles.dateRangeButton}
                textStyle={styles.dateRangeText}
                testID="team-date-range-trigger"
              >
                {formatTeamDateRange(range)}
              </Button>
            </View>
          </View>

          {body}
        </View>
      </ScrollView>
      <TeamDateRangeSheet
        visible={datePickerVisible}
        range={range}
        onClose={closeDatePicker}
        onApply={setRange}
      />
    </View>
  );
}

function MemberTabs({
  members,
  activeMemberId,
  onSelect,
}: {
  members: TeamMemberInsights[];
  activeMemberId: string;
  onSelect: (memberId: string) => void;
}): ReactElement {
  const compact = useIsCompactFormFactor();
  const tabs = members.map((member) => (
    <MemberTab
      key={member.id}
      member={member}
      active={member.id === activeMemberId}
      compact={compact}
      onSelect={onSelect}
    />
  ));
  if (compact) {
    return (
      <View style={[styles.memberTabs, styles.memberTabsWrap]} testID="team-member-tabs">
        {tabs}
      </View>
    );
  }
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.memberTabs}
      testID="team-member-tabs"
    >
      {tabs}
    </ScrollView>
  );
}

function MemberTab({
  member,
  active,
  compact,
  onSelect,
}: {
  member: TeamMemberInsights;
  active: boolean;
  compact: boolean;
  onSelect: (memberId: string) => void;
}): ReactElement {
  const handlePress = useCallback(() => onSelect(member.id), [member.id, onSelect]);
  const accessibilityState = useMemo(() => ({ selected: active }), [active]);
  const style = useMemo(
    () => [styles.memberTab, compact && styles.memberTabCompact, active && styles.memberTabActive],
    [active, compact],
  );

  return (
    <PressHighlight
      accessibilityRole="tab"
      accessibilityState={accessibilityState}
      onPress={handlePress}
      style={style}
      highlightStyle={styles.memberTabHighlight}
      testID={`team-member-${member.id}`}
    >
      <Text style={[styles.memberName, active && styles.memberNameActive]}>{member.name}</Text>
      <Text style={styles.memberMeta}>
        {formatTeamDuration(member.seconds)} · {member.sessions} 会话
      </Text>
    </PressHighlight>
  );
}

function MemberContent({
  member,
  team,
  onSessionPress,
}: {
  member: TeamMemberInsights;
  team: TeamInsights;
  onSessionPress: (row: TeamMetricBucket) => void;
}): ReactElement {
  const timeComponents = useMemo(
    () =>
      [...member.timeComponents].sort(
        (left, right) => SOURCE_ORDER.indexOf(left.key) - SOURCE_ORDER.indexOf(right.key),
      ),
    [member.timeComponents],
  );
  return (
    <>
      <View style={styles.statGrid}>
        <MetricStat label="估算投入" value={formatTeamDuration(member.seconds)} />
        <MetricStat label="会话" value={String(member.sessions)} />
        <MetricStat label="项目" value={String(member.projects.length)} />
        <MetricStat label="账户" value={String(member.accounts.length)} />
        <MetricStat label="完成轮次" value={String(member.completedTurns)} />
      </View>

      <Panel>
        <PanelHeading title="时间分布" note="并行会话已去重" />
        <View style={styles.chartGrid}>
          <View style={styles.chartPanel}>
            <TeamPieChart
              title="时间构成"
              rows={timeComponents}
              totalSeconds={member.seconds}
              labelFor={timeComponentLabel}
              testID="team-time-pie"
            />
          </View>
          <View style={styles.chartPanel}>
            <TeamPieChart
              title="项目"
              rows={member.projects}
              totalSeconds={member.seconds}
              testID="team-project-pie"
            />
          </View>
          <View style={styles.chartPanel}>
            <TeamPieChart
              title="账户"
              rows={member.accounts}
              totalSeconds={member.seconds}
              testID="team-account-pie"
            />
          </View>
        </View>
        <TeamPieChart
          title="会话"
          note={`${member.sessions} 个会话`}
          rows={member.sessionDistribution}
          totalSeconds={member.seconds}
          onRowPress={onSessionPress}
          testID="team-session-pie"
        />
      </Panel>

      <Panel>
        <PanelHeading title="时间热力图" note={`每格 15 分钟 · ${team.timeZone}`} />
        <Heatmap days={member.heatmap} />
      </Panel>
    </>
  );
}

function MetricStat({ label, value }: { label: string; value: string }): ReactElement {
  return (
    <View style={styles.statCard}>
      <Text style={styles.statLabel}>{label}</Text>
      <Text style={styles.statValue}>{value}</Text>
    </View>
  );
}

function Panel({
  children,
  style,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}): ReactElement {
  return <View style={[styles.panel, style]}>{children}</View>;
}

function PanelHeading({ title, note }: { title: string; note: string }): ReactElement {
  return (
    <View style={styles.panelHeading}>
      <Text style={styles.panelTitle}>{title}</Text>
      <Text style={styles.muted}>{note}</Text>
    </View>
  );
}

function HeatmapCell({
  date,
  slot,
  seconds,
  compact = false,
}: {
  date: string;
  slot: number;
  seconds: number;
  compact?: boolean;
}): ReactElement {
  const cellStyle = [
    styles.heatCell,
    compact && styles.heatCellCompact,
    { opacity: 0.16 + heatLevel(seconds) * 0.19 },
  ];
  const label = formatTeamHeatmapCellLabel(date, slot, seconds);
  if (seconds <= 0) {
    return <View accessibilityLabel={label} style={cellStyle} />;
  }
  return (
    <Tooltip delayDuration={80} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger
        accessibilityLabel={label}
        style={cellStyle}
        testID={`team-heatmap-cell-${date}-${slot}`}
      />
      <TooltipContent side="top" align="center" offset={8}>
        <Text style={styles.heatTooltipText}>{label}</Text>
      </TooltipContent>
    </Tooltip>
  );
}

function HeatmapLegend(): ReactElement {
  return (
    <View style={styles.heatLegend}>
      <Text style={styles.muted}>空缺</Text>
      {[0, 1, 2, 3, 4].map((level) => (
        <View key={level} style={[styles.heatLegendCell, { opacity: 0.16 + level * 0.19 }]} />
      ))}
      <Text style={styles.muted}>满 15 分钟</Text>
    </View>
  );
}

function CompactHeatmapDay({ day }: { day: TeamHeatmapDay }): ReactElement {
  const totalSeconds = day.slots.reduce((sum, seconds) => sum + seconds, 0);
  return (
    <View style={styles.heatmapCompactDay}>
      <View style={styles.heatmapCompactMeta}>
        <Text style={styles.heatmapDate}>{day.date.slice(5)}</Text>
        <Text style={styles.muted}>{formatTeamDuration(totalSeconds)}</Text>
      </View>
      {[0, 1].map((half) => (
        <View key={half} style={styles.heatmapCompactHalfRow}>
          <Text style={styles.heatmapHalfLabel}>{half === 0 ? "00–12" : "12–24"}</Text>
          <View style={styles.heatmapCompactHourGrid}>
            {Array.from({ length: 12 }, (_, offset) => {
              const hour = half * 12 + offset;
              return (
                <View key={hour} style={styles.heatmapCompactHour}>
                  <Text style={styles.heatmapHourLabel}>{String(hour).padStart(2, "0")}</Text>
                  <View style={styles.heatmapCompactCells}>
                    {day.slots.slice(hour * 4, hour * 4 + 4).map((seconds, quarter) => {
                      const slot = hour * 4 + quarter;
                      return (
                        <HeatmapCell
                          key={slot}
                          date={day.date}
                          slot={slot}
                          seconds={seconds}
                          compact
                        />
                      );
                    })}
                  </View>
                </View>
              );
            })}
          </View>
        </View>
      ))}
    </View>
  );
}

function Heatmap({ days }: { days: TeamHeatmapDay[] }): ReactElement {
  const compact = useIsCompactFormFactor();
  const activeDays = [...days]
    .filter((day) => day.slots.some((seconds) => seconds > 0))
    .sort((left, right) => right.date.localeCompare(left.date));
  if (activeDays.length === 0) {
    return <Text style={styles.muted}>当前范围没有可用的时间数据。</Text>;
  }
  if (compact) {
    return (
      <View style={styles.heatmapCompactDays} testID="team-heatmap">
        {activeDays.map((day) => (
          <CompactHeatmapDay key={day.date} day={day} />
        ))}
        <HeatmapLegend />
      </View>
    );
  }
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} testID="team-heatmap">
      <View style={styles.heatmapDays}>
        {activeDays.map((day) => (
          <View key={day.date} style={styles.heatmapRow}>
            <Text style={styles.heatmapDate}>{day.date.slice(5)}</Text>
            <View style={styles.heatmapSlots}>
              {Array.from(day.slots.entries()).map(([slot, seconds]) => {
                return (
                  <HeatmapCell
                    key={`${day.date}-${slot}`}
                    date={day.date}
                    slot={slot}
                    seconds={seconds}
                  />
                );
              })}
            </View>
          </View>
        ))}
        <HeatmapLegend />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => {
  const accent = teamAccentColor(theme);
  return {
    container: {
      flex: 1,
      backgroundColor: theme.colors.surface0,
    },
    scroll: {
      flex: 1,
      minHeight: 0,
    },
    scrollContent: {
      paddingHorizontal: { xs: theme.spacing[3], md: theme.spacing[6] },
      paddingTop: theme.spacing[4],
      paddingBottom: theme.spacing[8],
    },
    content: {
      width: "100%",
      maxWidth: 1320,
      alignSelf: "center",
      gap: theme.spacing[4],
    },
    headingRow: {
      flexDirection: "row",
      alignItems: "flex-start",
      justifyContent: "space-between",
      gap: theme.spacing[4],
    },
    headingRowCompact: {
      flexDirection: "column",
      gap: theme.spacing[3],
    },
    headingCopy: {
      flex: 1,
      minWidth: 0,
      gap: theme.spacing[1],
    },
    headingActions: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "flex-end",
      flexWrap: "wrap",
      gap: theme.spacing[2],
    },
    headingActionsCompact: {
      width: "100%",
      justifyContent: "flex-start",
    },
    dateRangeButton: {
      maxWidth: "100%",
    },
    dateRangeText: {
      fontSize: theme.fontSize.sm,
      fontVariant: ["tabular-nums"],
    },
    eyebrow: {
      color: accent,
      fontSize: theme.fontSize.sm,
      fontWeight: theme.fontWeight.medium,
      letterSpacing: 0.8,
      textTransform: "uppercase",
    },
    title: {
      color: theme.colors.foreground,
      fontSize: theme.fontSize["2xl"],
      fontWeight: theme.fontWeight.semibold,
    },
    description: {
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.base,
      lineHeight: 22,
    },
    spinner: {
      color: theme.colors.foregroundMuted,
    },
    centered: {
      minHeight: 320,
      alignItems: "center",
      justifyContent: "center",
      gap: theme.spacing[3],
    },
    emptyState: {
      minHeight: 260,
      alignItems: "center",
      justifyContent: "center",
      gap: theme.spacing[3],
      borderWidth: 1,
      borderStyle: "dashed",
      borderColor: theme.colors.border,
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing[6],
    },
    emptyTitle: {
      color: theme.colors.foreground,
      fontSize: theme.fontSize.base,
      fontWeight: theme.fontWeight.medium,
    },
    muted: {
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.sm,
    },
    inlineError: {
      color: theme.colors.destructive,
      fontSize: theme.fontSize.sm,
    },
    memberTabs: {
      flexDirection: "row",
      gap: theme.spacing[2],
      paddingBottom: theme.spacing[1],
    },
    memberTabsWrap: {
      flexWrap: "wrap",
    },
    memberTab: {
      minWidth: 138,
      paddingVertical: theme.spacing[3],
      paddingHorizontal: theme.spacing[3],
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.colors.surface1,
      gap: theme.spacing[1],
    },
    memberTabCompact: {
      flexBasis: "44%",
      flexGrow: 1,
      minWidth: 0,
    },
    memberTabActive: {
      borderColor: accent,
      backgroundColor: theme.colors.surface2,
    },
    memberTabHighlight: {
      backgroundColor: theme.colors.surface2,
    },
    memberName: {
      color: theme.colors.foreground,
      fontSize: theme.fontSize.sm,
      fontWeight: theme.fontWeight.medium,
      minWidth: 0,
      flexShrink: 1,
    },
    memberNameActive: {
      color: accent,
    },
    memberMeta: {
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.sm,
    },
    statGrid: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: theme.spacing[3],
    },
    statCard: {
      flexGrow: 1,
      flexBasis: 148,
      minWidth: 140,
      padding: theme.spacing[4],
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.colors.surface1,
      gap: theme.spacing[2],
    },
    statLabel: {
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.sm,
    },
    statValue: {
      color: theme.colors.foreground,
      fontSize: theme.fontSize.xl,
      fontWeight: theme.fontWeight.semibold,
      fontVariant: ["tabular-nums"],
    },
    chartGrid: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: theme.spacing[4],
    },
    chartPanel: {
      flexGrow: 1,
      flexBasis: 260,
      minWidth: 240,
    },
    heatmapPanel: {
      flex: 0.95,
    },
    panel: {
      width: "100%",
      minWidth: 0,
      padding: theme.spacing[4],
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.borderRadius.xl,
      backgroundColor: theme.colors.surface1,
      gap: theme.spacing[4],
    },
    panelHeading: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: theme.spacing[3],
    },
    panelTitle: {
      color: theme.colors.foreground,
      fontSize: theme.fontSize.base,
      fontWeight: theme.fontWeight.semibold,
    },
    allocationGrid: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: theme.spacing[4],
    },
    allocation: {
      flexGrow: 1,
      flexBasis: 230,
      minWidth: 0,
      gap: theme.spacing[2],
    },
    allocationTitle: {
      color: theme.colors.foreground,
      fontSize: theme.fontSize.sm,
      fontWeight: theme.fontWeight.medium,
    },
    allocationList: {
      gap: theme.spacing[2],
    },
    allocationRow: {
      gap: theme.spacing[1],
    },
    allocationLabels: {
      flexDirection: "row",
      justifyContent: "space-between",
      gap: theme.spacing[2],
    },
    allocationLabel: {
      flex: 1,
      minWidth: 0,
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.sm,
    },
    allocationShare: {
      color: theme.colors.foreground,
      fontSize: theme.fontSize.sm,
      fontVariant: ["tabular-nums"],
    },
    allocationTrack: {
      height: 5,
      overflow: "hidden",
      borderRadius: theme.borderRadius.full,
      backgroundColor: theme.colors.surface3,
    },
    allocationFill: {
      height: "100%",
      borderRadius: theme.borderRadius.full,
      backgroundColor: accent,
    },
    tokenRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: theme.spacing[3],
    },
    tokenValue: {
      color: theme.colors.foreground,
      fontSize: theme.fontSize.sm,
      fontVariant: ["tabular-nums"],
    },
    heatmapDays: {
      minWidth: 760,
      gap: theme.spacing[2],
    },
    heatmapCompactDays: {
      gap: theme.spacing[3],
    },
    heatmapCompactDay: {
      gap: theme.spacing[1],
      paddingTop: theme.spacing[2],
      borderTopWidth: 1,
      borderTopColor: theme.colors.border,
    },
    heatmapCompactMeta: {
      flexDirection: "row",
      alignItems: "baseline",
      justifyContent: "space-between",
      gap: theme.spacing[2],
    },
    heatmapCompactHalfRow: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: theme.spacing[1],
    },
    heatmapHalfLabel: {
      width: 34,
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.sm,
      lineHeight: 12,
      textAlign: "right",
    },
    heatmapCompactHourGrid: {
      flex: 1,
      flexDirection: "row",
      flexWrap: "wrap",
      gap: theme.spacing[1],
      minWidth: 0,
    },
    heatmapCompactHour: {
      flexBasis: "14%",
      flexGrow: 1,
      minWidth: 0,
      gap: 2,
    },
    heatmapHourLabel: {
      color: theme.colors.foregroundMuted,
      fontSize: 7,
      lineHeight: 8,
      textAlign: "center",
    },
    heatmapCompactCells: {
      flexDirection: "row",
      gap: 1,
      height: 10,
    },
    heatmapRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing[2],
    },
    heatmapDate: {
      width: 42,
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.sm,
      fontVariant: ["tabular-nums"],
    },
    heatmapSlots: {
      flex: 1,
      flexDirection: "row",
      gap: 2,
    },
    heatCell: {
      flex: 1,
      height: 12,
      borderRadius: 2,
      backgroundColor: accent,
    },
    heatCellCompact: {
      height: 10,
    },
    heatLegend: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing[1],
      marginTop: theme.spacing[2],
    },
    heatLegendCell: {
      width: 16,
      height: 10,
      borderRadius: 2,
      backgroundColor: accent,
    },
    heatTooltipText: {
      color: theme.colors.foreground,
      fontSize: theme.fontSize.sm,
      fontVariant: ["tabular-nums"],
    },
  };
});
