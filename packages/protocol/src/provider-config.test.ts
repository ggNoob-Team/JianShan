import { describe, expect, it } from "vitest";
import {
  AgentProviderRuntimeSettingsMapSchema,
  ProviderCommandSchema,
  ProviderOverridesSchema,
  ProviderPaseoToolsPolicySchema,
  ProviderProfileModelSchema,
  ProviderRuntimeSettingsSchema,
} from "./provider-config.js";

describe("provider configuration schemas", () => {
  it("parses each provider command mode", () => {
    expect(ProviderCommandSchema.parse({ mode: "default" })).toEqual({ mode: "default" });
    expect(ProviderCommandSchema.parse({ mode: "append", args: ["--verbose"] })).toEqual({
      mode: "append",
      args: ["--verbose"],
    });
    expect(
      ProviderCommandSchema.parse({ mode: "replace", argv: ["custom-agent", "--json"] }),
    ).toEqual({
      mode: "replace",
      argv: ["custom-agent", "--json"],
    });
  });

  it.each([
    { mode: "append", args: [1] },
    { mode: "replace", argv: [] },
    { mode: "replace", argv: [""] },
    { mode: "unknown" },
  ])("rejects invalid provider command %#", (input) => {
    expect(ProviderCommandSchema.safeParse(input).success).toBe(false);
  });

  it("parses runtime settings, tool policy, and model metadata", () => {
    expect(
      ProviderRuntimeSettingsSchema.parse({
        command: { mode: "append", args: ["--model", "gpt-5"] },
        env: { API_MODE: "test" },
        disallowedTools: ["network"],
      }),
    ).toEqual({
      command: { mode: "append", args: ["--model", "gpt-5"] },
      env: { API_MODE: "test" },
      disallowedTools: ["network"],
    });
    expect(
      ProviderPaseoToolsPolicySchema.parse({ enabled: false, disabledTools: ["read_file"] }),
    ).toEqual({
      enabled: false,
      disabledTools: ["read_file"],
    });
    expect(
      ProviderProfileModelSchema.parse({
        id: "gpt-5",
        label: "GPT-5",
        thinkingOptions: [{ id: "high", label: "High", isDefault: true }],
      }),
    ).toEqual({
      id: "gpt-5",
      label: "GPT-5",
      thinkingOptions: [{ id: "high", label: "High", isDefault: true }],
    });
  });

  it("accepts built-in and valid custom provider overrides", () => {
    expect(
      ProviderOverridesSchema.parse({
        codex: { label: "Codex local", options: { reasoning: "high" } },
        "my-provider": {
          extends: "codex",
          label: "My provider",
          command: ["my-agent"],
          models: [{ id: "model-1", label: "Model 1" }],
        },
        "acp-provider": { extends: "acp", label: "ACP provider", command: ["acp-agent"] },
      }),
    ).toEqual({
      codex: { label: "Codex local", options: { reasoning: "high" } },
      "my-provider": {
        extends: "codex",
        label: "My provider",
        command: ["my-agent"],
        models: [{ id: "model-1", label: "Model 1" }],
      },
      "acp-provider": { extends: "acp", label: "ACP provider", command: ["acp-agent"] },
    });
  });

  it.each([
    { "bad.id": {} },
    { custom: { extends: "codex" } },
    { custom: { extends: "unknown", label: "Custom" } },
    { custom: { extends: "acp", label: "Custom" } },
  ])("rejects invalid provider override %#", (input) => {
    expect(ProviderOverridesSchema.safeParse(input).success).toBe(false);
  });

  it("parses runtime settings keyed by provider", () => {
    expect(
      AgentProviderRuntimeSettingsMapSchema.parse({
        codex: { command: { mode: "default" } },
        custom: { env: { MODE: "test" } },
      }),
    ).toEqual({
      codex: { command: { mode: "default" } },
      custom: { env: { MODE: "test" } },
    });
  });
});
