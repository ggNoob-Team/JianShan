import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { findModelByReference } from "@/provider-selection/model-catalog";
import type { StagedProviderSwitch } from "./store";

function inheritSetting(
  current: string | null | undefined,
  choices: readonly { id: string }[] | undefined,
  fallback?: string | null,
) {
  if (current && (choices?.some((choice) => choice.id === current) || current === fallback))
    return current;
  return fallback ?? choices?.[0]?.id ?? null;
}

export function resolveSwitchSettings(
  entry: ProviderSnapshotEntry | null,
  modelId: string | null,
  current: Partial<Pick<StagedProviderSwitch, "modeId" | "thinkingOptionId">>,
) {
  const model = modelId
    ? findModelByReference(entry?.models ?? null, modelId)
    : (entry?.models?.find((candidate) => candidate.isDefault) ?? entry?.models?.[0]);
  return {
    modeId: inheritSetting(current.modeId, entry?.modes, entry?.defaultModeId),
    thinkingOptionId: inheritSetting(
      current.thinkingOptionId,
      model?.thinkingOptions,
      model?.defaultThinkingOptionId,
    ),
  };
}

/** A profile without a model changes settings only when its provider is already live. */
export function isModelSwitch(
  provider: string | null | undefined,
  model: string | null | undefined,
  target: { provider: string; model?: string | null },
) {
  return target.provider !== provider || Boolean(target.model && target.model !== model);
}
