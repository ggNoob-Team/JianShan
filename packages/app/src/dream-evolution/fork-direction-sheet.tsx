import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { DreamDirectionNode } from "@getpaseo/protocol/dream-evolution";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";

interface ForkDirectionSheetProps {
  visible: boolean;
  node: DreamDirectionNode | null;
  projectName: string;
  forkProgressSupported: boolean;
  forking: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (node: DreamDirectionNode, direction: string) => void;
}

export function ForkDirectionSheet({
  visible,
  node,
  projectName,
  forkProgressSupported,
  forking,
  error,
  onClose,
  onSubmit,
}: ForkDirectionSheetProps) {
  const { t } = useTranslation();
  const [direction, setDirection] = useState("");
  const requiresDirection = Boolean(forkProgressSupported && node?.fork_progress_id);
  const canSubmit = Boolean(
    node?.forkable &&
    (node.fork_progress_id || node.fork_node_id) &&
    (!requiresDirection || direction.trim()),
  );

  useEffect(() => {
    if (visible) setDirection("");
  }, [node?.node_id, visible]);

  const handleClose = useCallback(() => {
    if (!forking) onClose();
  }, [forking, onClose]);

  const handleSubmit = useCallback(() => {
    if (!node || !canSubmit || forking) return;
    onSubmit(node, direction.trim());
  }, [canSubmit, direction, forking, node, onSubmit]);

  const header = useMemo<SheetHeader>(
    () => ({
      title: t("dreamEvolution.forkSheetTitle"),
      subtitle: node
        ? t("dreamEvolution.forkSheetSubtitle", { title: node.title })
        : t("dreamEvolution.forkProjectSubtitle", { project: projectName }),
    }),
    [node, projectName, t],
  );

  const footer = useMemo(
    () => (
      <View style={styles.footer}>
        <Button
          size="md"
          variant="secondary"
          style={styles.footerButton}
          disabled={forking}
          onPress={handleClose}
        >
          {t("common.actions.cancel")}
        </Button>
        <Button
          size="md"
          variant="default"
          style={styles.footerButton}
          loading={forking}
          disabled={!canSubmit}
          onPress={handleSubmit}
          testID="dream-direction-fork-submit"
        >
          {t("dreamEvolution.forkSubmit")}
        </Button>
      </View>
    ),
    [canSubmit, forking, handleClose, handleSubmit, t],
  );

  return (
    <AdaptiveModalSheet
      header={header}
      visible={visible}
      onClose={handleClose}
      footer={footer}
      desktopMaxWidth={480}
      testID="dream-direction-fork-sheet"
    >
      <View style={styles.content}>
        <Field
          label={t("dreamEvolution.direction")}
          hint={t("dreamEvolution.forkDirectionHint")}
          error={error}
          testID="dream-direction-fork-field"
        >
          {requiresDirection ? (
            <FormTextInput
              initialValue=""
              resetKey={`${node?.node_id ?? "none"}:${visible}`}
              onChangeText={setDirection}
              multiline
              numberOfLines={3}
              placeholder={t("dreamEvolution.forkDirectionPlaceholder")}
              accessibilityLabel={t("dreamEvolution.forkDirectionPlaceholder")}
              editable={!forking}
              testID="dream-direction-fork-direction"
              style={styles.input}
            />
          ) : (
            <Text style={styles.legacyHint}>{t("dreamEvolution.forkNodeHint")}</Text>
          )}
        </Field>
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.spacing[4] },
  input: { minHeight: 96, textAlignVertical: "top" },
  legacyHint: {
    padding: theme.spacing[3],
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.md,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 19,
  },
  footer: { width: "100%", flexDirection: "row", gap: theme.spacing[2] },
  footerButton: { flex: 1 },
}));
