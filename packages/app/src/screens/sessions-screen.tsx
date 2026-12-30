import { useIsFocused } from "expo-router/react-navigation";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { StackScreenHeader } from "@/components/headers/stack-screen-header";
import { HostFilter } from "@/components/hosts/host-filter";
import { ALL_HOSTS_OPTION_ID } from "@/components/hosts/host-picker";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { SearchField } from "@/components/ui/search-field";
import { useAgentHistory, type AgentHistoryResult } from "@/hooks/use-agent-history";
import { useDebouncedSearchQuery } from "@/hooks/use-debounced-value";
import { useImportSession } from "@/hooks/use-import-session";
import { useHosts } from "@/runtime/host-runtime";
import type { Theme } from "@/styles/theme";
import { SessionHistoryList } from "./session-history-list";

const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function hostOptionTestID(serverId: string) {
  return `sessions-host-filter-item-${serverId}`;
}

export function SessionsScreen() {
  const focused = useIsFocused();
  return <View style={styles.container}>{focused ? <SessionsContent /> : null}</View>;
}

function SessionsContent() {
  const { t } = useTranslation();
  const hosts = useHosts();
  const [selectedHost, setSelectedHost] = useState(ALL_HOSTS_OPTION_ID);
  const [input, setInput] = useState("");
  const clearSearch = useCallback(() => setInput(""), []);
  const search = useDebouncedSearchQuery(input.trim(), 200);
  const serverId = hosts.find((host) => host.serverId === selectedHost)?.serverId ?? null;
  const history = useAgentHistory({ serverId, search });
  const showHostFilter = hosts.length > 1;
  const query = history.isSearchSupported ? search : "";
  return (
    <>
      <StackScreenHeader title={t("sessions.title")} />
      {showHostFilter || history.isSearchSupported ? (
        <View style={styles.filters}>
          {history.isSearchSupported ? (
            <SearchField
              value={input}
              onChangeText={setInput}
              placeholder={t("sessions.searchPlaceholder")}
              clearAccessibilityLabel={t("sessions.actions.clearSearch")}
              testID="sessions-search-input"
              clearTestID="sessions-search-clear"
            />
          ) : null}
          {showHostFilter ? (
            <HostFilter
              hosts={hosts}
              selectedHost={serverId ?? ALL_HOSTS_OPTION_ID}
              onSelectHost={setSelectedHost}
              triggerTestID="sessions-host-filter-trigger"
              hostOptionTestID={hostOptionTestID}
            />
          ) : null}
        </View>
      ) : null}
      {history.hostErrors.length > 0 ? (
        <View style={styles.errors} testID="sessions-host-errors">
          {history.hostErrors.map((error) => (
            <Text key={error.serverId} style={styles.error}>
              {t("sessions.hostLoadFailed", { host: error.serverName })}
            </Text>
          ))}
        </View>
      ) : null}
      <SessionsBody history={history} search={query} clearSearch={clearSearch} />
    </>
  );
}

interface SessionsBodyProps {
  history: AgentHistoryResult;
  search: string;
  clearSearch: () => void;
}

function SessionsBody({ history, search, clearSearch }: SessionsBodyProps) {
  const { t } = useTranslation();
  const { isSearchTruncated, hasMore, isLoadingMore, loadMore } = history;
  const footer = useMemo(() => {
    if (isSearchTruncated) {
      return <Text style={styles.hint}>{t("sessions.tooManyMatches")}</Text>;
    }
    if (!hasMore) return null;
    return (
      <Button variant="ghost" onPress={loadMore} disabled={isLoadingMore}>
        {t(isLoadingMore ? "common.loading" : "sessions.actions.loadMore")}
      </Button>
    );
  }, [hasMore, isLoadingMore, isSearchTruncated, loadMore, t]);

  if (history.isInitialLoad) {
    return (
      <View style={styles.centered}>
        <ThemedLoadingSpinner size="large" uniProps={mutedColorMapping} />
      </View>
    );
  }
  if (history.agents.length > 0) {
    return (
      <SessionHistoryList
        agents={history.agents}
        search={search}
        onRefresh={history.refreshAll}
        refreshing={history.isRevalidating}
        footer={footer}
      />
    );
  }
  if (history.isError || history.hostErrors.length > 0) {
    return (
      <View style={styles.centered}>
        <Text style={styles.hint}>{t("agentStream.historyLoadFailed")}</Text>
        <Button variant="ghost" onPress={history.refreshAll}>
          {t("common.actions.retry")}
        </Button>
      </View>
    );
  }
  return <EmptySessions searching={search.length > 0} clearSearch={clearSearch} />;
}

function EmptySessions({
  searching,
  clearSearch,
}: {
  searching: boolean;
  clearSearch: () => void;
}) {
  const { t } = useTranslation();
  const importSession = useImportSession();
  return (
    <View style={styles.centered} testID="sessions-empty">
      <Text style={styles.hint}>{t(searching ? "sessions.noMatches" : "sessions.empty")}</Text>
      {searching ? (
        <Button variant="ghost" onPress={clearSearch}>
          {t("sessions.actions.clearSearch")}
        </Button>
      ) : null}
      <Button variant="ghost" onPress={importSession.open}>
        {t("importSession.title")}
      </Button>
      {importSession.sheet}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: { flex: 1, backgroundColor: theme.colors.surface0 },
  filters: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: { xs: theme.spacing[3], md: theme.spacing[6] },
    paddingTop: theme.spacing[4],
  },
  centered: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    gap: theme.spacing[4],
    padding: theme.spacing[6],
  },
  hint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.base, textAlign: "center" },
  errors: {
    paddingHorizontal: { xs: theme.spacing[3], md: theme.spacing[6] },
    paddingTop: theme.spacing[3],
    gap: theme.spacing[1],
  },
  error: { color: theme.colors.destructive, fontSize: theme.fontSize.sm },
}));
