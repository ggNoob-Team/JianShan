import { useCallback, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Pencil } from "lucide-react-native";
import { MAX_HOST_DEVICE_REMARK_LENGTH, type HostDeviceSummary } from "@getpaseo/protocol/hosts";
import { AdaptiveRenameModal } from "@/components/rename-modal";
import { useFetchQuery } from "@/data/query";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { Alert as InlineAlert } from "@/components/ui/alert";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { PressHighlight } from "@/components/ui/press-highlight";
import { StatusBadge, type StatusBadgeVariant } from "@/components/ui/status-badge";
import {
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
  useHostRuntimeSnapshot,
  useHosts,
} from "@/runtime/host-runtime";
import { useHostClientIdentity } from "@/runtime/use-host-client-identity";
import { settingsStyles } from "@/styles/settings";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { useSessionStore } from "@/stores/session-store";
import { resolveHostDevicePresentation } from "./host-devices-model";

const DEVICE_REFRESH_INTERVAL_MS = 5_000;
const ThemedPencil = withUnistyles(Pencil);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

interface HostDeviceListState {
  error: unknown;
  isLoading: boolean;
  data?: HostDeviceSummary[];
}

function HostDevicesContent({
  connected,
  hasServerInfo,
  supported,
  devices,
  canEditRemarks,
  onEdit,
}: {
  connected: boolean;
  hasServerInfo: boolean;
  supported: boolean;
  devices: HostDeviceListState;
  canEditRemarks: boolean;
  onEdit: (device: HostDeviceSummary) => void;
}) {
  const { t } = useTranslation();
  let content: ReactNode;
  if (!connected) {
    content = (
      <InlineAlert
        size="sm"
        variant="warning"
        title={t("settings.host.devices.offline")}
        testID="host-devices-offline"
      />
    );
  } else if (!hasServerInfo) {
    content = (
      <View style={styles.loading} testID="host-devices-loading">
        <LoadingSpinner color={styles.spinner.color} />
        <Text style={settingsStyles.rowHint}>{t("settings.host.devices.loading")}</Text>
      </View>
    );
  } else if (!supported) {
    content = (
      <InlineAlert
        size="sm"
        variant="warning"
        title={t("settings.host.devices.updateRequired")}
        testID="host-devices-update-required"
      />
    );
  } else if (devices.error) {
    content = (
      <InlineAlert
        size="sm"
        variant="error"
        title={t("settings.host.devices.loadFailed")}
        description={devices.error instanceof Error ? devices.error.message : String(devices.error)}
        testID="host-devices-error"
      />
    );
  } else if (devices.isLoading && !devices.data) {
    content = (
      <View style={styles.loading} testID="host-devices-loading">
        <LoadingSpinner color={styles.spinner.color} />
        <Text style={settingsStyles.rowHint}>{t("settings.host.devices.loading")}</Text>
      </View>
    );
  } else if (devices.data && devices.data.length > 0) {
    content = (
      <View style={settingsStyles.card} testID="host-devices-list">
        {devices.data.map((device, index) => (
          <HostDeviceRow
            key={device.registrationId}
            device={device}
            isFirst={index === 0}
            canEdit={canEditRemarks}
            onEdit={onEdit}
          />
        ))}
      </View>
    );
  } else {
    content = (
      <View style={[settingsStyles.card, styles.empty]} testID="host-devices-empty">
        <Text style={styles.emptyText}>{t("settings.host.devices.empty")}</Text>
      </View>
    );
  }
  return content;
}

export function HostDevicesPage({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const host = useHosts().find((candidate) => candidate.serverId === serverId);
  const client = useHostRuntimeClient(serverId);
  const snapshot = useHostRuntimeSnapshot(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const serverInfo = useSessionStore((state) => state.sessions[serverId]?.serverInfo ?? null);
  const supported = serverInfo?.features?.hostDeviceList === true;
  const clientIdentity = useHostClientIdentity(serverId);
  const canEditRemarks =
    clientIdentity.clientRole === "admin" && serverInfo?.features?.hostDeviceRemarks === true;
  const devices = useFetchQuery<HostDeviceSummary[]>({
    queryKey: ["host-devices", serverId, snapshot?.clientGeneration ?? 0],
    queryFn: () => client!.listHostDevices(),
    dataShape: "list",
    enabled: Boolean(client) && connected && supported,
    staleTimeMs: DEVICE_REFRESH_INTERVAL_MS,
    refetchInterval: DEVICE_REFRESH_INTERVAL_MS,
    retry: false,
  });
  const [editingDevice, setEditingDevice] = useState<HostDeviceSummary | null>(null);
  const closeRemarkEditor = useCallback(() => setEditingDevice(null), []);
  const openRemarkEditor = useCallback((device: HostDeviceSummary) => setEditingDevice(device), []);
  const refetchDevices = devices.refetch;
  const submitRemark = useCallback(
    async (value: string) => {
      if (!client || !editingDevice) {
        throw new Error(t("settings.host.devices.offline"));
      }
      const remark = value.trim() || null;
      await client.setHostDeviceRemark(editingDevice.registrationId, remark);
      await refetchDevices();
    },
    [client, editingDevice, refetchDevices, t],
  );

  if (!host) {
    return (
      <InlineAlert
        size="sm"
        variant="error"
        title={t("settings.host.devices.hostMissing")}
        testID="host-devices-host-missing"
      />
    );
  }

  return (
    <>
      <SettingsSection title={t("settings.host.devices.title")}>
        <Text style={settingsStyles.rowHint}>{t("settings.host.devices.hint")}</Text>
        <HostDevicesContent
          connected={connected}
          hasServerInfo={serverInfo !== null}
          supported={supported}
          devices={devices}
          canEditRemarks={canEditRemarks}
          onEdit={openRemarkEditor}
        />
      </SettingsSection>
      <AdaptiveRenameModal
        visible={editingDevice !== null}
        title={t("settings.host.devices.remark.modalTitle")}
        initialValue={editingDevice?.remark ?? ""}
        placeholder={t("settings.host.devices.remark.placeholder")}
        submitLabel={t("common.actions.save")}
        allowEmpty
        maxLength={MAX_HOST_DEVICE_REMARK_LENGTH}
        onClose={closeRemarkEditor}
        onSubmit={submitRemark}
        testID="host-device-remark-modal"
      />
    </>
  );
}

function HostDeviceRow({
  device,
  isFirst,
  canEdit,
  onEdit,
}: {
  device: HostDeviceSummary;
  isFirst: boolean;
  canEdit: boolean;
  onEdit: (device: HostDeviceSummary) => void;
}) {
  const { t } = useTranslation();
  const presentation = resolveHostDevicePresentation(device);
  const connectivityLabel = t(`settings.host.devices.connectivity.${presentation.connectivity}`);
  const backgroundLabel = t(`settings.host.devices.background.${presentation.background}`);
  const connectivityVariant = resolveConnectivityVariant(presentation.connectivity);
  const backgroundVariant = resolveBackgroundVariant(presentation.background);
  const remark = device.remark?.trim();
  const handleEdit = useCallback(() => onEdit(device), [device, onEdit]);

  return (
    <View
      style={[settingsStyles.row, !isFirst && settingsStyles.rowBorder, styles.deviceRow]}
      testID={`host-device-row-${device.registrationId}`}
    >
      <View style={settingsStyles.rowContent}>
        <View style={styles.deviceHeader}>
          <Text style={[settingsStyles.rowTitle, styles.deviceName]} numberOfLines={1}>
            {device.name}
          </Text>
          {canEdit ? (
            <PressHighlight
              onPress={handleEdit}
              hitSlop={8}
              style={styles.editButton}
              accessibilityRole="button"
              accessibilityLabel={t("settings.host.devices.remark.editLabel", {
                name: device.name,
              })}
              testID={`host-device-remark-edit-${device.registrationId}`}
            >
              <ThemedPencil size={ICON_SIZE.sm} uniProps={mutedColorMapping} />
            </PressHighlight>
          ) : null}
        </View>
        {remark ? (
          <Text
            style={styles.deviceRemark}
            numberOfLines={2}
            testID={`host-device-remark-${device.registrationId}`}
          >
            {t("settings.host.devices.remarkValue", { remark })}
          </Text>
        ) : null}
        {device.lastOnlineAt ? (
          <Text style={settingsStyles.rowHint}>
            {t("settings.host.devices.lastOnline", {
              time: new Date(device.lastOnlineAt).toLocaleString(),
            })}
          </Text>
        ) : null}
        {device.status === "online" && device.activityKnown ? (
          <Text style={settingsStyles.rowHint}>
            {t("settings.host.devices.activity", {
              agents: device.activeAgentCount,
              controls: device.activeControlSessionCount,
            })}
          </Text>
        ) : null}
      </View>
      <View style={styles.statuses}>
        <View style={styles.statusField}>
          <Text style={styles.statusLabel}>{t("settings.host.devices.columns.online")}</Text>
          <StatusBadge label={connectivityLabel} variant={connectivityVariant} />
        </View>
        <View style={styles.statusField}>
          <Text style={styles.statusLabel}>{t("settings.host.devices.columns.background")}</Text>
          <StatusBadge label={backgroundLabel} variant={backgroundVariant} />
        </View>
      </View>
    </View>
  );
}

function resolveConnectivityVariant(
  connectivity: ReturnType<typeof resolveHostDevicePresentation>["connectivity"],
): StatusBadgeVariant {
  if (connectivity === "online") return "success";
  if (connectivity === "connecting") return "warning";
  return "muted";
}

function resolveBackgroundVariant(
  background: ReturnType<typeof resolveHostDevicePresentation>["background"],
): StatusBadgeVariant {
  if (background === "running") return "success";
  if (background === "unknown") return "warning";
  return "muted";
}

const styles = StyleSheet.create((theme) => ({
  loading: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[4],
  },
  spinner: {
    color: theme.colors.foregroundMuted,
  },
  empty: {
    alignItems: "center",
    padding: theme.spacing[4],
  },
  emptyText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  deviceRow: {
    flexWrap: "wrap",
  },
  deviceHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  deviceName: {
    flexShrink: 1,
  },
  editButton: {
    padding: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
  },
  deviceRemark: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    marginTop: theme.spacing[1],
  },
  statuses: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[3],
  },
  statusField: {
    gap: theme.spacing[1],
  },
  statusLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
