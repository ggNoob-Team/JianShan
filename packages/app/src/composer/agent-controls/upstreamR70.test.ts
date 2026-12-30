import { describe, expect, it } from "vitest";
import type { AgentModelDefinition } from "@getpaseo/protocol/agent-types";
import { resolveAgentModelSelection } from "./utils";

const models = [
  {
    provider: "codex",
    id: "gpt-5.4",
    label: "GPT-5.4",
    aliases: ["default"],
    thinkingOptions: [
      { id: "medium", label: "Medium" },
      { id: "high", label: "High", isDefault: true },
    ],
    defaultThinkingOptionId: "high",
  },
] satisfies AgentModelDefinition[];

describe("upstream composer model selection recovery", () => {
  it("recovers a stale runtime model from the configured model and keeps thinking state", () => {
    expect(
      resolveAgentModelSelection({
        models,
        runtimeModelId: "removed-model",
        configuredModelId: "gpt-5.4",
        runtimeThinkingOptionId: "medium",
        explicitThinkingOptionId: "high",
      }),
    ).toMatchObject({
      activeModelId: "gpt-5.4",
      displayModel: "GPT-5.4",
      selectedThinkingId: "medium",
      displayThinking: "Medium",
    });
  });

  it("uses the provider default after both model selections are empty", () => {
    expect(
      resolveAgentModelSelection({
        models: [{ ...models[0], isDefault: true }],
        runtimeModelId: null,
        configuredModelId: null,
        runtimeThinkingOptionId: null,
        explicitThinkingOptionId: null,
      }),
    ).toMatchObject({
      activeModelId: "gpt-5.4",
      displayModel: "GPT-5.4",
      selectedThinkingId: "high",
      displayThinking: "High",
    });
  });
});
