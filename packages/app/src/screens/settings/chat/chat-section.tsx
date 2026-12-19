import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { useThemeColorScheme } from "@/appearance/color-scheme";
import {
  SettingsCard,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@/components/settings";
import { UserMessageBubble, UserMessageBubbleText } from "@/components/user-message-bubble";
import { isNative } from "@/constants/platform";
import { useAppSettings, type AppSettings } from "@/hooks/use-settings";
import {
  USER_MESSAGE_BUBBLE_STYLES,
  type UserMessageBubbleStyle,
} from "@/styles/user-message-bubble-style";

const TOOL_CALL_DETAIL_LEVELS: readonly AppSettings["toolCallDetailLevel"][] = [
  "detailed",
  "overview",
];

export function ChatSection() {
  const { t } = useTranslation();
  const { settings, updateSettings } = useAppSettings();
  const colorScheme = useThemeColorScheme();

  const toolCallDetailOptions = useMemo(
    () =>
      TOOL_CALL_DETAIL_LEVELS.map((value) => ({
        value,
        label: t(`settings.general.toolCallDetail.options.${value}`),
      })),
    [t],
  );
  const userMessageStyleOptions = useMemo(
    () =>
      USER_MESSAGE_BUBBLE_STYLES.map((value) => ({
        value,
        label: t(`settings.general.userMessageStyle.options.${value}`),
      })),
    [t],
  );

  const changeToolCallDetailLevel = useCallback(
    (toolCallDetailLevel: AppSettings["toolCallDetailLevel"]) =>
      void updateSettings({ toolCallDetailLevel }),
    [updateSettings],
  );
  const changeUserMessageStyle = useCallback(
    (userMessageStyle: UserMessageBubbleStyle) => void updateSettings({ userMessageStyle }),
    [updateSettings],
  );
  const changeAutoExpandReasoning = useCallback(
    (autoExpandReasoning: boolean) => void updateSettings({ autoExpandReasoning }),
    [updateSettings],
  );
  const changeChatOutline = useCallback(
    (chatOutlineEnabled: boolean) => void updateSettings({ chatOutlineEnabled }),
    [updateSettings],
  );

  return (
    <View>
      <SettingsSection title={t("settings.appearance.detailLevel.title")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("settings.general.autoExpandReasoning.label")}
            hint={t("settings.general.autoExpandReasoning.description")}
            value={settings.autoExpandReasoning}
            onValueChange={changeAutoExpandReasoning}
          />
          <SettingsSelect
            label={t("settings.general.toolCallDetail.label")}
            hint={t("settings.general.toolCallDetail.description")}
            value={settings.toolCallDetailLevel}
            options={toolCallDetailOptions}
            onValueChange={changeToolCallDetailLevel}
          />
          {isNative ? null : (
            <SettingsSwitch
              label={t("settings.appearance.chatOutline.title")}
              hint={t("settings.appearance.chatOutline.description")}
              value={settings.chatOutlineEnabled}
              onValueChange={changeChatOutline}
            />
          )}
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title={t("settings.general.userMessageStyle.title")}>
        <SettingsCard>
          <SettingsSelect
            testID="user-message-style-select"
            label={t("settings.general.userMessageStyle.label")}
            hint={t("settings.general.userMessageStyle.description")}
            value={settings.userMessageStyle}
            options={userMessageStyleOptions}
            onValueChange={changeUserMessageStyle}
          />
          <View style={styles.preview} testID="user-message-style-preview">
            <Text style={styles.previewLabel}>
              {t("settings.general.userMessageStyle.previewLabel")}
            </Text>
            <View style={styles.previewStage}>
              <UserMessageBubble
                bubbleStyle={settings.userMessageStyle}
                colorScheme={colorScheme}
                compact
                testID="user-message-style-preview-bubble"
              >
                <UserMessageBubbleText
                  bubbleStyle={settings.userMessageStyle}
                  colorScheme={colorScheme}
                  message={t("settings.general.userMessageStyle.previewText")}
                  compact
                  selectable={false}
                />
              </UserMessageBubble>
            </View>
          </View>
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  preview: {
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[4],
  },
  previewLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  previewStage: {
    alignItems: "flex-end",
    justifyContent: "center",
    minHeight: 96,
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[4],
    backgroundColor: theme.colors.surface0,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
  },
}));
