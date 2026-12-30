import { findModelByReference } from "@/provider-selection/model-catalog";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import {
  type AgentModeColorTier,
  type AgentModeIcon,
  type AgentProviderDefinition,
  type AgentProviderModeDefinition,
} from "@getpaseo/protocol/provider-manifest";

function buildProviderModes(entry: ProviderSnapshotEntry): AgentProviderModeDefinition[] {
  const entryModes = entry.modes ?? [];

  return entryModes.map((mode) =>
    Object.assign({}, mode, {
      icon: (mode.icon ?? "ShieldCheck") as AgentModeIcon,
      colorTier: (mode.colorTier ?? "moderate") as AgentModeColorTier,
    }),
  );
}

export function buildProviderDefinitions(
  snapshotEntries: ProviderSnapshotEntry[] | undefined,
): AgentProviderDefinition[] {
  if (!snapshotEntries?.length) {
    return [];
  }

  return snapshotEntries.map((entry) => ({
    id: entry.provider,
    label: entry.label ?? entry.provider,
    description: entry.description ?? "",
    defaultModeId: entry.defaultModeId ?? null,
    modes: buildProviderModes(entry),
  }));
}

export function resolveProviderLabel(
  provider: string,
  snapshotEntries: ProviderSnapshotEntry[] | undefined,
): string {
  return snapshotEntries?.find((entry) => entry.provider === provider)?.label ?? provider;
}

export function resolveProviderDefinition(
  provider: string,
  snapshotEntries: ProviderSnapshotEntry[] | undefined,
): AgentProviderDefinition | undefined {
  return buildProviderDefinitions(snapshotEntries).find((definition) => definition.id === provider);
}

function modelLabel(
  provider: string,
  modelId: string | null | undefined,
  entries: ProviderSnapshotEntry[] | undefined,
) {
  const entry = entries?.find((item) => item.provider === provider);
  const id = modelId?.trim();
  if (!id)
    return entry?.models?.find((model) => model.isDefault)?.label ?? entry?.label ?? provider;
  return findModelByReference(entry?.models ?? null, id)?.label ?? id;
}

export function resolveSwitchLabels(
  change: {
    fromProvider: string;
    toProvider: string;
    fromModel?: string | null;
    toModel?: string | null;
  },
  entries: ProviderSnapshotEntry[] | undefined,
) {
  const from = modelLabel(change.fromProvider, change.fromModel, entries);
  const to = modelLabel(change.toProvider, change.toModel, entries);
  if (from !== to || change.fromProvider === change.toProvider) return { from, to };
  const source = resolveProviderLabel(change.fromProvider, entries);
  const target = resolveProviderLabel(change.toProvider, entries);
  return {
    from: `${from} (${source === target ? change.fromProvider : source})`,
    to: `${to} (${source === target ? change.toProvider : target})`,
  };
}
