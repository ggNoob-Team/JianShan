import { expect, test } from "vitest";
import type { AgentModelDefinition, ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import {
  normalizeListProviderModelsPayload,
  normalizeProviderSnapshotUpdateMessage,
  normalizeProvidersSnapshotPayload,
} from "./normalize-provider-models.js";

const model = (overrides: Partial<AgentModelDefinition> = {}): AgentModelDefinition => ({
  provider: "codex",
  id: "gpt-test",
  label: "GPT Test",
  thinkingOptions: [
    { id: "balanced", label: "Balanced" },
    { id: "deep", label: "Deep", isDefault: true },
  ],
  ...overrides,
});

const entry = (overrides: Partial<ProviderSnapshotEntry> = {}): ProviderSnapshotEntry => ({
  provider: "codex",
  status: "ready",
  enabled: true,
  models: [model()],
  ...overrides,
});

test("normalizes a model default from its marked thinking option without mutating the payload", () => {
  const originalModel = model();
  const payload = {
    provider: "codex",
    models: [originalModel],
    fetchedAt: "2026-12-28T00:00:00.000Z",
    requestId: "models-1",
  };

  const normalized = normalizeListProviderModelsPayload(payload);

  expect(normalized).not.toBe(payload);
  expect(normalized.models).not.toBe(payload.models);
  expect(normalized.models?.[0]).toEqual({
    ...originalModel,
    defaultThinkingOptionId: "deep",
  });
  expect(originalModel.defaultThinkingOptionId).toBeUndefined();
});

test("preserves identity when all provider models are already normalized or absent", () => {
  const normalizedModel = model({ defaultThinkingOptionId: "deep" });
  const modelsPayload = {
    provider: "codex",
    models: [normalizedModel],
    fetchedAt: "2026-12-28T00:00:00.000Z",
    requestId: "models-2",
  };
  const absentPayload = {
    provider: "claude",
    fetchedAt: "2026-12-28T00:00:00.000Z",
    requestId: "models-3",
  };

  expect(normalizeListProviderModelsPayload(modelsPayload)).toBe(modelsPayload);
  expect(normalizeListProviderModelsPayload(absentPayload)).toBe(absentPayload);
});

test("expands compact snapshots and applies per-provider freshness timestamps", () => {
  const payload = {
    cwd: "/repo",
    entries: [entry({ models: undefined })],
    compactSnapshot: {
      entries: [
        {
          provider: "codex",
          status: "ready" as const,
          enabled: true,
          models: [
            {
              id: "gpt-test",
              label: "GPT Test",
              isSelectable: true,
              thinkingSet: 0,
            },
          ],
        },
      ],
      thinkingSets: [{ options: [{ id: "deep", label: "Deep" }], defaultOptionId: "deep" }],
    },
    fetchedAt: { codex: "2026-12-28T01:02:03.000Z" },
    generatedAt: "2026-12-28T01:00:00.000Z",
    requestId: "snapshot-1",
  };

  const normalized = normalizeProvidersSnapshotPayload(payload);

  expect(normalized.entries).toEqual([
    {
      provider: "codex",
      status: "ready",
      enabled: true,
      fetchedAt: "2026-12-28T01:02:03.000Z",
      models: [
        {
          provider: "codex",
          id: "gpt-test",
          label: "GPT Test",
          isSelectable: true,
          thinkingOptions: [{ id: "deep", label: "Deep" }],
          defaultThinkingOptionId: "deep",
        },
      ],
    },
  ]);
  expect(normalized.compactSnapshot).toBe(payload.compactSnapshot);
});

test("can leave compact snapshots untouched and ignores non-provider update messages", () => {
  const payload = {
    entries: [entry()],
    compactSnapshot: {
      entries: [entry({ models: undefined })],
      thinkingSets: [],
    },
    generatedAt: "2026-12-28T00:00:00.000Z",
    requestId: "snapshot-2",
  };
  const update: Extract<SessionOutboundMessage, { type: "agent_update" }> = {
    type: "agent_update",
    payload: { kind: "remove", agentId: "agent-1" },
  };

  expect(normalizeProvidersSnapshotPayload(payload, false)).toBe(payload);
  expect(normalizeProviderSnapshotUpdateMessage(update)).toBe(update);
});
