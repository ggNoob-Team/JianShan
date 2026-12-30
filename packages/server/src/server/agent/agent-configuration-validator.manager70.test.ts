import { describe, expect, test } from "vitest";

import { validateAgentConfigurationAgainstProvider } from "./agent-configuration-validator.js";
import type { AgentMode, AgentModelDefinition, ProviderSnapshotEntry } from "./agent-sdk-types.js";

const modes: AgentMode[] = [{ id: "plan", label: "Plan" }];
const models: AgentModelDefinition[] = [
  {
    provider: "codex",
    id: "gpt-5.4",
    label: "GPT-5.4",
    isDefault: true,
    aliases: ["latest"],
    thinkingOptions: [{ id: "medium", label: "Medium" }],
  },
  {
    provider: "codex",
    id: "hidden-model",
    label: "Hidden",
    isSelectable: false,
  },
];
const provider: ProviderSnapshotEntry = {
  provider: "codex",
  status: "ready",
  enabled: true,
  models,
  modes,
};

describe("agent configuration validation boundaries", () => {
  test("accepts a selectable model alias and its thinking option", () => {
    expect(
      validateAgentConfigurationAgainstProvider({
        input: {
          provider: "codex",
          model: "latest",
          modeId: "plan",
          thinkingOptionId: "medium",
        },
        provider,
      }),
    ).toEqual([]);
  });

  test("reports every unavailable requested field without treating hidden models as selectable", () => {
    expect(
      validateAgentConfigurationAgainstProvider({
        input: {
          provider: "codex",
          model: "hidden-model",
          modeId: "interactive",
          thinkingOptionId: "high",
        },
        provider,
      }),
    ).toEqual([
      {
        path: ["model"],
        message: "Model 'hidden-model' is not available for provider 'codex'",
      },
      {
        path: ["modeId"],
        message: "Mode 'interactive' is not available for provider 'codex'",
      },
      {
        path: ["thinkingOptionId"],
        message: "Thinking option 'high' is not available for provider 'codex'",
      },
    ]);
  });

  test("validates thinking options against the default model when no model is requested", () => {
    expect(
      validateAgentConfigurationAgainstProvider({
        input: { provider: "codex", thinkingOptionId: "high" },
        provider,
      }),
    ).toEqual([
      {
        path: ["thinkingOptionId"],
        message: "Thinking option 'high' is not available for provider 'codex'",
      },
    ]);
  });
});
