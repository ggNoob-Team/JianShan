import { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import Summary from "lucide-react-native/icons/summary";
import { useDisclosureHold } from "@/agent-stream/disclosure";
import { getTurnDurationLabel } from "@/components/assistant-turn-footer-label";
import { ExpandableBadge } from "@/components/message";
import { useOverviewSummaryLabel } from "@/tool-calls/detail-level/overview/label";
import type { TurnSummaryItem } from "@/types/stream";

/**
 * The row a collapsed turn leaves under its user message, styled like a tool-call group.
 * Pressing it opens the turn's rows beneath it.
 */
export const TurnSummaryLine = memo(function TurnSummaryLine({
  item,
  durationMs,
  onExpandedChange,
}: {
  item: TurnSummaryItem;
  durationMs?: number | null;
  onExpandedChange: (hostId: string, expanded: boolean) => void;
}) {
  const { t } = useTranslation();
  const label = useOverviewSummaryLabel(item.tools) || t("turnSummary.details");
  const hold = useDisclosureHold();
  const toggle = useCallback(
    () => hold(() => onExpandedChange(item.hostId, !item.expanded)),
    [hold, onExpandedChange, item.expanded, item.hostId],
  );

  return (
    <ExpandableBadge
      testID="turn-summary"
      label={label}
      accessibilityLabel={label}
      secondaryLabel={durationMs != null ? getTurnDurationLabel(durationMs, t) : undefined}
      icon={Summary}
      isExpanded={item.expanded}
      onToggle={toggle}
      borderlessWhenExpanded
    />
  );
});
