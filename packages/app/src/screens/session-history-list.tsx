import { isAgentBusy } from "@getpaseo/protocol/agent-state-bucket";
import { useCallback, useMemo, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import {
  FlatList,
  Text,
  View,
  type ListRenderItem,
  type PressableStateCallbackType,
} from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ArchivedBadge } from "@/components/archived-mark";
import { useProviderIcon } from "@/components/provider-icons";
import { DensityIcon } from "@/components/ui/density-icon";
import { HighlightedText } from "@/components/ui/highlighted-text";
import { findHighlightRanges } from "@/components/ui/highlighted-text-segments";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { PressHighlight } from "@/components/ui/press-highlight";
import { StatusBadge } from "@/components/ui/status-badge";
import { useToast } from "@/contexts/toast-context";
import type { AggregatedAgent } from "@/hooks/use-aggregated-agents";
import { useArchiveAgent } from "@/hooks/use-archive-agent";
import { useCompactTimeAgo } from "@/hooks/use-time-ago";
import type { Theme } from "@/styles/theme";
import { confirmDialog } from "@/utils/confirm-dialog";
import { toErrorMessage } from "@/utils/error-messages";
import { navigateToAgent } from "@/utils/navigate-to-agent";

const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

type DateSection = "today" | "yesterday" | "thisWeek" | "thisMonth" | "older";
type HistoryRow = { key: string; section: DateSection } | { key: string; agent: AggregatedAgent };

function calendarDay(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
}

function dateSection(daysAgo: number): DateSection {
  if (daysAgo <= 0) return "today";
  if (daysAgo === 1) return "yesterday";
  if (daysAgo <= 7) return "thisWeek";
  if (daysAgo <= 30) return "thisMonth";
  return "older";
}

// useAgentHistory merges all hosts and pages in descending activity order, including searches.
function historyRows(agents: readonly AggregatedAgent[]): HistoryRow[] {
  const today = calendarDay(new Date());
  const rows: HistoryRow[] = [];
  let previous: DateSection | undefined;
  for (const agent of agents) {
    const section = dateSection(today - calendarDay(agent.lastActivityAt));
    if (previous !== section) {
      rows.push({ key: section, section });
      previous = section;
    }
    rows.push({ key: `${agent.serverId}:${agent.id}`, agent });
  }
  return rows;
}

interface SessionHistoryListProps {
  agents: readonly AggregatedAgent[];
  search: string;
  refreshing: boolean;
  onRefresh: () => void;
  footer: ReactElement | null;
}

export function SessionHistoryList({
  agents,
  search,
  refreshing,
  onRefresh,
  footer,
}: SessionHistoryListProps) {
  const { t } = useTranslation();
  const rows = useMemo(() => historyRows(agents), [agents]);
  const renderItem = useCallback<ListRenderItem<HistoryRow>>(
    ({ item }) => {
      if ("section" in item) {
        return <Text style={styles.section}>{t(`agentList.dateSections.${item.section}`)}</Text>;
      }
      return <SessionRow agent={item.agent} search={search} />;
    },
    [search, t],
  );
  return (
    <FlatList
      data={rows}
      renderItem={renderItem}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      refreshing={refreshing}
      onRefresh={onRefresh}
      ListFooterComponent={footer}
      testID="sessions-list"
    />
  );
}

function ActivityTime({ date }: { date: Date }) {
  const time = useCompactTimeAgo(date);
  return <Text style={styles.meta}>{time}</Text>;
}

function rowStyle({ hovered }: PressableStateCallbackType) {
  return [styles.row, hovered && styles.hovered];
}

interface SessionRowProps {
  agent: AggregatedAgent;
  search: string;
}

function SessionRow({ agent, search }: SessionRowProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const { archiveAgent, isArchivingAgent } = useArchiveAgent();
  const { serverId, id: agentId, workspaceId, projectPlacement } = agent;
  const archiving = isArchivingAgent({ serverId, agentId });
  const ProviderIcon = useProviderIcon(agent.provider, serverId);
  const title = agent.title || t("agentList.fallbackTitle");
  const workspace = projectPlacement?.workspaceName;
  const project = projectPlacement?.projectName;
  const branch = projectPlacement?.checkout.currentBranch;
  const pending = agent.pendingPermissionCount ?? 0;
  const handlePress = useCallback(() => {
    navigateToAgent({ serverId, agentId, workspaceId, pin: true });
  }, [serverId, agentId, workspaceId]);

  const handleArchive = useCallback(async () => {
    const confirmed = await confirmDialog({
      title: t("agentList.archiveSheet.archive"),
      message: isAgentBusy(agent) ? t("agentList.archiveSheet.runningAgent") : title,
      confirmLabel: t("agentList.archiveSheet.archive"),
      cancelLabel: t("common.actions.cancel"),
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await archiveAgent({ serverId, agentId });
      toast.show(t("workspace.tabs.toasts.agentArchived"));
    } catch (error) {
      toast.error(toErrorMessage(error));
    }
  }, [agent, agentId, archiveAgent, serverId, t, title, toast]);

  const suffix = `${serverId}-${agentId}`;
  return (
    <PressHighlight
      accessibilityRole="button"
      testID={`agent-row-${suffix}`}
      style={rowStyle}
      highlightStyle={styles.pressed}
      disabled={archiving}
      onPress={handlePress}
      onLongPress={agent.archivedAt ? undefined : handleArchive}
    >
      <DensityIcon icon={ProviderIcon} size="md" color="foregroundMuted" />
      <View style={styles.details}>
        <View style={styles.line}>
          <HighlightedText
            text={title}
            ranges={findHighlightRanges(search, title, { typoTolerant: true })}
            style={styles.title}
            numberOfLines={1}
            testID={`agent-row-title-${suffix}`}
          />
          {archiving ? <ThemedLoadingSpinner size="small" uniProps={mutedColorMapping} /> : null}
          {agent.archivedAt ? <ArchivedBadge /> : null}
          {pending > 0 ? (
            <StatusBadge
              variant="warning"
              label={t("agentList.badges.pending", { count: pending })}
            />
          ) : null}
        </View>
        <View style={styles.line}>
          <Text style={styles.meta} numberOfLines={1}>
            {agent.serverLabel}
          </Text>
          {project ? (
            <ContextField value={project} search={search} testID={`agent-row-project-${suffix}`} />
          ) : null}
          {workspace ? (
            <ContextField
              value={workspace}
              search={search}
              testID={`agent-row-workspace-${suffix}`}
            />
          ) : null}
          {branch ? (
            <ContextField value={branch} search={search} testID={`agent-row-branch-${suffix}`} />
          ) : null}
        </View>
      </View>
      <ActivityTime date={agent.lastActivityAt} />
    </PressHighlight>
  );
}

interface ContextFieldProps {
  value: string;
  search: string;
  testID: string;
}

function ContextField({ value, search, testID }: ContextFieldProps) {
  return (
    <>
      <Text style={styles.meta}>·</Text>
      <HighlightedText
        text={value}
        ranges={findHighlightRanges(search, value, { typoTolerant: true })}
        style={styles.meta}
        numberOfLines={1}
        testID={testID}
      />
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: {
    paddingHorizontal: { xs: theme.spacing[3], md: theme.spacing[6] },
    paddingBottom: theme.spacing[6],
  },
  section: {
    paddingHorizontal: theme.spacing[3],
    paddingTop: theme.spacing[4],
    paddingBottom: theme.spacing[2],
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    gap: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
  },
  hovered: { backgroundColor: theme.colors.surface1 },
  pressed: { backgroundColor: theme.colors.surface2 },
  details: { flex: 1, minWidth: 0, gap: theme.spacing[1] },
  line: { flexDirection: "row", alignItems: "center", gap: theme.spacing[1] },
  title: { flexShrink: 1, fontSize: theme.fontSize.base, color: theme.colors.foreground },
  meta: { flexShrink: 1, fontSize: theme.fontSize.sm, color: theme.colors.foregroundMuted },
}));
