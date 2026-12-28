import ChevronRight from "lucide-react-native/icons/chevron-right";
import { useCallback, useMemo, useState } from "react";
import { Text, View, type PressableStateCallbackType } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { DreamDirectionActivity } from "@getpaseo/protocol/dream-evolution";
import { PressHighlight } from "@/components/ui/press-highlight";
import { StatusBadge } from "@/components/ui/status-badge";
import { isWeb } from "@/constants/platform";

export interface DirectionProgressRowProps {
  event: DreamDirectionActivity;
  phaseLabel: string;
  occurredAt: string;
  t: (key: string, options?: Record<string, unknown>) => string;
  testID: string;
}

function ProgressField({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <Text style={styles.fieldValue}>{value || "—"}</Text>
    </View>
  );
}

export function DirectionProgressRow({
  event,
  phaseLabel,
  occurredAt,
  t,
  testID,
}: DirectionProgressRowProps) {
  const [expanded, setExpanded] = useState(false);
  const toggleExpanded = useCallback(() => setExpanded((current) => !current), []);
  const roundLabel = t("dreamEvolution.round", { round: event.round });
  const toggleLabel = expanded
    ? t("dreamEvolution.collapseDetail")
    : t("dreamEvolution.expandDetail");
  const accessibilityState = useMemo(() => ({ expanded }), [expanded]);
  const webExpandedProps = useMemo(
    () => (isWeb ? ({ "aria-expanded": expanded } as const) : null),
    [expanded],
  );
  const evidenceToggleStyle = useCallback(
    ({ pressed }: PressableStateCallbackType) => [
      styles.evidenceToggle,
      pressed && styles.evidenceTogglePressed,
    ],
    [],
  );

  return (
    <View style={styles.progressRow} testID={testID}>
      <Text style={styles.progressRound}>
        {roundLabel} · {phaseLabel}
      </Text>
      <ProgressField label={t("dreamEvolution.summary")} value={event.summary} />
      <PressHighlight
        {...webExpandedProps}
        accessibilityRole="button"
        accessibilityLabel={`${toggleLabel} · ${roundLabel}`}
        accessibilityState={accessibilityState}
        onPress={toggleExpanded}
        style={evidenceToggleStyle}
        testID={`${testID}-toggle`}
      >
        <Text style={styles.evidenceToggleLabel}>{toggleLabel}</Text>
        <View style={[styles.evidenceChevron, expanded && styles.evidenceChevronExpanded]}>
          <ChevronRight size={12} color="#8ca3bc" />
        </View>
      </PressHighlight>
      {expanded ? (
        <View style={styles.detailsBody} testID={`${testID}-content`}>
          <View style={styles.badgeRow}>
            <StatusBadge
              label={event.decision || event.progress || "—"}
              variant="muted"
              size="xs"
            />
            <StatusBadge label={event.source || "—"} variant="muted" size="xs" />
          </View>
          <ProgressField label={t("dreamEvolution.goalGap")} value={event.goal_gap} />
          <ProgressField label={t("dreamEvolution.nextAction")} value={event.next_action} />
          <ProgressField label={t("dreamEvolution.blockedReason")} value={event.blocked_reason} />
          <ProgressField label={t("dreamEvolution.occurredAt")} value={occurredAt} />
          <View style={styles.evidenceBlock}>
            <Text style={styles.fieldLabel}>{t("dreamEvolution.evidence")}</Text>
            {event.evidence.length > 0 ? (
              event.evidence.map((item) => (
                <View key={`${testID}-${item}`} style={styles.evidenceItem}>
                  <Text style={styles.evidenceBullet}>•</Text>
                  <Text style={styles.evidenceText}>{item}</Text>
                </View>
              ))
            ) : (
              <Text style={styles.noEvidence}>{t("dreamEvolution.noEvidence")}</Text>
            )}
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  progressRow: {
    gap: 2,
    padding: theme.spacing[2],
    borderLeftWidth: 2,
    borderLeftColor: "#22d3ee",
    backgroundColor: "#0b1b2c",
  },
  progressRound: {
    color: "#22d3ee",
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  evidenceToggle: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    marginTop: theme.spacing[1],
    marginLeft: -theme.spacing[1],
    paddingHorizontal: theme.spacing[1],
    paddingVertical: 2,
    borderRadius: theme.borderRadius.base,
  },
  evidenceTogglePressed: { backgroundColor: "#132a43" },
  evidenceToggleLabel: {
    color: "#8ca3bc",
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  evidenceChevron: {},
  evidenceChevronExpanded: { transform: [{ rotate: "90deg" }] },
  detailsBody: {
    gap: 6,
    marginTop: theme.spacing[1],
    paddingTop: theme.spacing[2],
    borderTopWidth: 1,
    borderTopColor: "#263a55",
  },
  badgeRow: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[1] },
  field: { gap: 2 },
  fieldLabel: {
    color: "#526b84",
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    textTransform: "uppercase",
  },
  fieldValue: { color: "#e8f1fb", fontSize: theme.fontSize.sm, lineHeight: 19 },
  evidenceBlock: { gap: 6, marginTop: theme.spacing[1] },
  evidenceItem: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  evidenceBullet: { color: "#526b84", fontSize: theme.fontSize.sm, lineHeight: 19 },
  evidenceText: {
    flexShrink: 1,
    color: "#8ca3bc",
    fontSize: theme.fontSize.sm,
    lineHeight: 19,
  },
  noEvidence: { color: "#8ca3bc", fontSize: theme.fontSize.sm, lineHeight: 19 },
}));
