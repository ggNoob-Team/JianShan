import { describe, expect, test } from "vitest";

import { mapOmpModel } from "./map-omp-model.js";
import type { OmpModel } from "./rpc-types.js";

describe("OMP model normalization", () => {
  test("maps a non-reasoning model without inventing thinking controls", () => {
    const model: OmpModel = { provider: "openai", id: "gpt-5", name: "GPT 5" };

    expect(mapOmpModel(model, "omp")).toEqual({
      provider: "omp",
      id: "openai/gpt-5",
      label: "GPT 5",
      description: "openai/gpt-5",
      metadata: { provider: "openai", modelId: "gpt-5" },
      thinkingOptions: undefined,
      defaultThinkingOptionId: undefined,
    });
  });

  test("filters reported efforts, always exposes auto, and selects the reported default", () => {
    const model: OmpModel = {
      provider: "anthropic",
      id: "claude-sonnet",
      reasoning: true,
      thinking: { efforts: ["high", "medium", "unknown", "auto"], defaultLevel: "high" },
    };

    expect(mapOmpModel(model, "omp")).toEqual({
      provider: "omp",
      id: "anthropic/claude-sonnet",
      label: "claude-sonnet",
      description: "anthropic/claude-sonnet",
      metadata: { provider: "anthropic", modelId: "claude-sonnet" },
      thinkingOptions: [
        { id: "auto", label: "Auto", description: "OMP picks the effort each turn" },
        { id: "medium", label: "Medium", description: "Balanced reasoning" },
        { id: "high", label: "High", description: "Deeper reasoning", isDefault: true },
      ],
      defaultThinkingOptionId: "high",
    });
  });

  test("falls back to the complete effort catalog when the provider reports no known effort", () => {
    const model: OmpModel = {
      provider: "local",
      id: "reasoning-model",
      reasoning: true,
      thinking: { efforts: ["vendor-specific"] },
    };

    const mapped = mapOmpModel(model, "omp");
    expect(mapped.defaultThinkingOptionId).toBe("medium");
    expect(mapped.thinkingOptions).toHaveLength(8);
    expect(mapped.thinkingOptions?.find((option) => option.id === "medium")).toEqual({
      id: "medium",
      label: "Medium",
      description: "Balanced reasoning",
      isDefault: true,
    });
  });
});
