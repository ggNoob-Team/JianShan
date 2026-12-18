import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { RelayConsentPrompt } from "@/components/relay-consent-prompt";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { Alert as InlineAlert } from "@/components/ui/alert";
import { Switch } from "@/components/ui/switch";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useLocalDaemonServerId } from "@/hooks/use-is-local-daemon";
import {
  useHostMutations,
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
} from "@/runtime/host-runtime";
import { settingsStyles } from "@/styles/settings";
import {
  resolveHostClientName,
  resolveRemoteLocalHostOnlySameUser,
  type HostProfile,
} from "@/types/host-connection";

const RELAY_DOCS_URL = "https://paseo.sh/docs/security";
const RELAY_PROMPT_SNAP_POINTS = ["72%", "92%"];

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function resolveAccessSwitchDisabled(input: {
  isSaving: boolean;
  isEnablingRelay: boolean;
  isRelayPromptOpen: boolean;
  isConfigLoading: boolean;
  offline: boolean;
}): boolean {
  return (
    input.isSaving ||
    input.isEnablingRelay ||
    input.isRelayPromptOpen ||
    input.isConfigLoading ||
    input.offline
  );
}

function resolveSameUserSwitchDisabled(input: {
  isSaving: boolean;
  isEnablingRelay: boolean;
  isRelayPromptOpen: boolean;
  hasRemoteClientName: boolean;
  enabled: boolean;
  offline: boolean;
}): boolean {
  return (
    input.isSaving ||
    input.isEnablingRelay ||
    input.isRelayPromptOpen ||
    !input.hasRemoteClientName ||
    (input.enabled && input.offline)
  );
}

function RemoteLocalHostSameUserRow(input: {
  value: boolean;
  hasRemoteClientName: boolean;
  disabled: boolean;
  onValueChange: (next: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={[settingsStyles.row, settingsStyles.rowBorder]}>
      <View style={settingsStyles.rowContent}>
        <Text style={settingsStyles.rowTitle}>
          {t("settings.host.remoteLocalHost.sameUserOnly.toggle")}
        </Text>
        <Text style={settingsStyles.rowHint}>
          {input.hasRemoteClientName
            ? t("settings.host.remoteLocalHost.sameUserOnly.hint")
            : t("settings.host.remoteLocalHost.sameUserOnly.nameRequired")}
        </Text>
      </View>
      <Switch
        value={input.value}
        disabled={input.disabled}
        onValueChange={input.onValueChange}
        accessibilityLabel={t("settings.host.remoteLocalHost.sameUserOnly.accessibilityLabel")}
        testID="host-page-remote-local-host-same-user-switch"
      />
    </View>
  );
}

export function RemoteLocalHostAccessCard({ host }: { host: HostProfile }) {
  const { t } = useTranslation();
  const localServerId = useLocalDaemonServerId();
  const localClient = useHostRuntimeClient(localServerId ?? "");
  const remoteConnected = useHostRuntimeIsConnected(host.serverId);
  const localConnected = useHostRuntimeIsConnected(localServerId ?? "");
  const { config, isLoading: isConfigLoading, patchConfig } = useDaemonConfig(localServerId);
  const { setRemoteLocalHostAccess, setRemoteLocalHostSameUserOnly } = useHostMutations();
  const [isSaving, setIsSaving] = useState(false);
  const [isEnablingRelay, setIsEnablingRelay] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [relayError, setRelayError] = useState<string | null>(null);
  const [isRelayPromptOpen, setIsRelayPromptOpen] = useState(false);
  const canConfigureRelay = localClient?.getLastServerInfoMessage()?.features?.relayConfig === true;
  const enabled =
    host.remoteLocalHost?.enabled === true && host.remoteLocalHost.localServerId === localServerId;
  const hasRemoteClientName = resolveHostClientName(host) !== undefined;
  const onlySameUser = resolveRemoteLocalHostOnlySameUser(host);
  const offline = !remoteConnected || !localConnected;
  const accessDisabled = resolveAccessSwitchDisabled({
    isSaving,
    isEnablingRelay,
    isRelayPromptOpen,
    isConfigLoading,
    offline,
  });
  const sameUserDisabled = resolveSameUserSwitchDisabled({
    isSaving,
    isEnablingRelay,
    isRelayPromptOpen,
    hasRemoteClientName,
    enabled,
    offline,
  });
  const relayPromptHeader = useMemo<SheetHeader>(
    () => ({ title: t("settings.host.remoteLocalHost.relayPrompt.title") }),
    [t],
  );

  const save = useCallback(async (mutation: () => Promise<void>) => {
    setIsSaving(true);
    setError(null);
    try {
      await mutation();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setIsSaving(false);
    }
  }, []);

  const updateAccess = useCallback(
    (next: boolean) => save(() => setRemoteLocalHostAccess(host.serverId, next)),
    [host.serverId, save, setRemoteLocalHostAccess],
  );

  const handleValueChange = useCallback(
    (next: boolean) => {
      if (!next || config?.relay?.enabled === true) {
        void updateAccess(next);
        return;
      }
      setRelayError(null);
      setIsRelayPromptOpen(true);
    },
    [config?.relay?.enabled, updateAccess],
  );

  const handleSameUserOnlyChange = useCallback(
    (next: boolean) => {
      void save(() => setRemoteLocalHostSameUserOnly(host.serverId, next));
    },
    [host.serverId, save, setRemoteLocalHostSameUserOnly],
  );

  const closeRelayPrompt = useCallback(() => {
    if (isEnablingRelay) return;
    setIsRelayPromptOpen(false);
  }, [isEnablingRelay]);
  const enableRelayAndAccess = useCallback(() => {
    setIsEnablingRelay(true);
    setRelayError(null);
    void patchConfig({ relay: { enabled: true } })
      .then(async (nextConfig) => {
        if (!nextConfig) {
          throw new Error(t("workspace.terminal.hostDisconnected"));
        }
        await setRemoteLocalHostAccess(host.serverId, true);
        setIsRelayPromptOpen(false);
        return undefined;
      })
      .catch((cause) => {
        setRelayError(errorMessage(cause));
      })
      .finally(() => setIsEnablingRelay(false));
  }, [host.serverId, patchConfig, setRemoteLocalHostAccess, t]);

  if (!localServerId || localServerId === host.serverId) return null;

  return (
    <>
      <SettingsSection title={t("settings.host.remoteLocalHost.title")}>
        <View style={settingsStyles.card} testID="host-page-remote-local-host-card">
          <View style={settingsStyles.row}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>
                {t("settings.host.remoteLocalHost.toggle")}
              </Text>
              <Text style={settingsStyles.rowHint}>{t("settings.host.remoteLocalHost.hint")}</Text>
              {offline ? (
                <Text style={settingsStyles.rowHint}>
                  {t("settings.host.remoteLocalHost.offline")}
                </Text>
              ) : null}
            </View>
            <Switch
              value={enabled}
              disabled={accessDisabled}
              onValueChange={handleValueChange}
              accessibilityLabel={t("settings.host.remoteLocalHost.accessibilityLabel")}
              testID="host-page-remote-local-host-switch"
            />
          </View>
          <RemoteLocalHostSameUserRow
            value={onlySameUser}
            hasRemoteClientName={hasRemoteClientName}
            disabled={sameUserDisabled}
            onValueChange={handleSameUserOnlyChange}
          />
          {error ? (
            <View style={[settingsStyles.row, settingsStyles.rowBorder]}>
              <InlineAlert
                size="sm"
                variant="error"
                title={t("settings.host.remoteLocalHost.failed")}
                description={error}
                testID="host-page-remote-local-host-error"
              />
            </View>
          ) : null}
        </View>
      </SettingsSection>

      <AdaptiveModalSheet
        header={relayPromptHeader}
        visible={isRelayPromptOpen}
        onClose={closeRelayPrompt}
        snapPoints={RELAY_PROMPT_SNAP_POINTS}
        desktopMaxWidth={480}
        testID="host-page-remote-local-host-relay-prompt"
      >
        <RelayConsentPrompt
          title={t("pairing.device.enableTitle")}
          description={t("settings.host.remoteLocalHost.relayPrompt.description")}
          docsUrl={RELAY_DOCS_URL}
          docsLabel={t("pairing.device.relayDocs")}
          docsAccessibilityLabel={t("pairing.device.relayDocsAccessibility")}
          enableLabel={t("pairing.device.enableRelay")}
          enablingLabel={t("pairing.device.enablingRelay")}
          retryLabel={t("pairing.device.retry")}
          cancelLabel={t("pairing.device.notNow")}
          updateRequired={t("pairing.device.updateRequired")}
          footerHint={t("settings.host.remoteLocalHost.relayPrompt.footerHint")}
          pending={isEnablingRelay}
          error={relayError}
          canConfigureRelay={canConfigureRelay}
          onEnable={enableRelayAndAccess}
          onCancel={closeRelayPrompt}
        />
      </AdaptiveModalSheet>
    </>
  );
}
