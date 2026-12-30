import { describe, expect, it } from "vitest";
import type {
  AgentModelDefinition,
  ProviderSnapshotEntry,
  ProviderStatus,
} from "@getpaseo/protocol/agent-types";
import {
  resolveProviderSnapshotEntry,
  shortModelLabel,
  normalizeModelId,
  resolveAgentModelSelection,
} from "./utils";

describe("agent control model and feature state", () => {
  it("normalizes model ids and resolves the runtime model over stale configuration", () => {
    expect(normalizeModelId("  ")).toBeNull();
    expect(normalizeModelId(" gpt-runtime ")).toBe("gpt-runtime");

    const models: AgentModelDefinition[] = [
      {
        provider: "codex",
        id: "gpt-runtime",
        label: "Runtime model",
        aliases: ["runtime-alias"],
        isDefault: true,
        thinkingOptions: [
          { id: "medium", label: "Medium" },
          { id: "high", label: "High", isDefault: true },
        ],
        defaultThinkingOptionId: "high",
      },
    ];
    expect(
      resolveAgentModelSelection({
        models,
        runtimeModelId: "runtime-alias",
        configuredModelId: "stale-model",
        runtimeThinkingOptionId: "medium",
        explicitThinkingOptionId: "high",
      }),
    ).toMatchObject({
      activeModelId: "gpt-runtime",
      displayModel: "Runtime model",
      selectedThinkingId: "medium",
      displayThinking: "Medium",
    });
  });

  it("falls back to a configured unknown model while preserving an explicit thinking choice", () => {
    const selection = resolveAgentModelSelection({
      models: [
        {
          provider: "codex",
          id: "default-model",
          label: "Default model",
          isDefault: true,
          thinkingOptions: [{ id: "high", label: "High" }],
          defaultThinkingOptionId: "high",
        },
      ],
      runtimeModelId: null,
      configuredModelId: "custom-model",
      runtimeThinkingOptionId: null,
      explicitThinkingOptionId: "max",
    });
    expect(selection.activeModelId).toBe("custom-model");
    expect(selection.displayModel).toBe("custom-model");
    expect(selection.selectedModel).toBeNull();
    expect(selection.selectedThinkingId).toBe("max");
  });

  it("shortens namespaced labels and resolves provider snapshots without guessing", () => {
    expect(shortModelLabel("openrouter/gpt-5.5")).toBe("gpt-5.5");
    expect(shortModelLabel("52/56 display")).toBe("56 display");
    const entry = {
      provider: "codex",
      status: "ready" as ProviderStatus,
      enabled: true,
      models: [],
    } satisfies ProviderSnapshotEntry;
    expect(resolveProviderSnapshotEntry([entry], "codex")).toBe(entry);
    expect(resolveProviderSnapshotEntry([entry], "missing")).toBeNull();
    expect(resolveProviderSnapshotEntry(undefined, "codex")).toBeNull();
  });
});
