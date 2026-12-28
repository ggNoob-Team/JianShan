import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text } from "react-native";
import ExternalLink from "lucide-react-native/icons/external-link";
import RotateCw from "lucide-react-native/icons/rotate-cw";
import { withUnistyles } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { useSettingsRowLayout } from "@/components/settings/row-density";
import { useDaemonStatus } from "@/desktop/hooks/use-daemon-status";
import { openExternalUrl } from "@/utils/open-external-url";

const ThemedExternalLink = withUnistyles(ExternalLink);
const ThemedRotateCw = withUnistyles(RotateCw);

export function LocalAdminConsoleSection() {
  const { t } = useTranslation();
  const { data, isLoading, error, refetch } = useDaemonStatus();
  const daemonStatus = data?.status ?? null;
  const adminUrl = daemonStatus?.adminUrl ?? null;

  const handleOpen = useCallback(() => {
    if (adminUrl) void openExternalUrl(adminUrl);
  }, [adminUrl]);
  const handleRefresh = useCallback(() => {
    refetch();
  }, [refetch]);

  const refreshIcon = useMemo(() => <ThemedRotateCw size={14} />, []);
  const openIcon = useMemo(() => <ThemedExternalLink size={14} />, []);
  const refreshButton = useMemo(
    () => (
      <Button
        variant="ghost"
        size="sm"
        leftIcon={refreshIcon}
        onPress={handleRefresh}
        disabled={isLoading}
        testID="refresh-local-admin-console"
      >
        {t("common.actions.retry")}
      </Button>
    ),
    [handleRefresh, isLoading, refreshIcon, t],
  );

  const layout = useSettingsRowLayout();
  const hint = useMemo(
    () => (
      <>
        {adminUrl ? (
          <Text style={layout.hint} selectable>
            {adminUrl}
          </Text>
        ) : null}
        <Text style={layout.hint}>{t("desktop.daemon.admin.hint")}</Text>
      </>
    ),
    [adminUrl, layout, t],
  );

  return (
    <SettingsSection title={t("desktop.daemon.admin.title")} trailing={refreshButton}>
      <SettingsCard>
        <SettingsRow hint={hint} error={error ?? undefined}>
          <Button
            variant="outline"
            leftIcon={openIcon}
            onPress={handleOpen}
            disabled={!adminUrl}
            testID="open-local-admin-console"
          >
            {t("desktop.daemon.admin.open")}
          </Button>
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  );
}
