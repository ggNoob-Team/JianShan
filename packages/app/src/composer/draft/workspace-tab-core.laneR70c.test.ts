import { describe, expect, it } from "vitest";
import { validateDraftSubmission } from "./workspace-tab-core";

const readyComposer = {
  providerDefinitions: [{ id: "codex" }],
  selectedProvider: "codex",
  isModelLoading: false,
  effectiveModelId: "gpt-5.4",
  availableModels: [{ id: "gpt-5.4" }],
};

function validate(overrides: Partial<Parameters<typeof validateDraftSubmission>[0]> = {}) {
  return validateDraftSubmission({
    text: "prompt",
    allowsEmptyAutoSubmit: false,
    composerState: readyComposer,
    autoSubmitConfig: null,
    workspaceDirectory: "/repo",
    isConnected: true,
    ...overrides,
  });
}

describe("workspace draft submission recovery", () => {
  it("reports the first actionable blocker for empty text before host or model state", () => {
    expect(validate({ text: "   ", isConnected: false, workspaceDirectory: null })).toBe(
      "Initial prompt is required",
    );
  });

  it("keeps auto-submit blocked when the selected host has no providers", () => {
    expect(
      validate({
        composerState: {
          ...readyComposer,
          providerDefinitions: [],
          selectedProvider: null,
          effectiveModelId: null,
          availableModels: [],
        },
        autoSubmitConfig: { provider: "codex", model: "gpt-5.4" },
      }),
    ).toBe("No available providers on the selected host");
  });

  it("requires a provider selection when providers exist but none is selected", () => {
    expect(
      validate({
        composerState: {
          ...readyComposer,
          selectedProvider: null,
        },
      }),
    ).toBe("Select model");
  });

  it("keeps attachment-only auto-submit drafts valid when the workspace is ready", () => {
    expect(
      validate({
        text: "",
        allowsEmptyAutoSubmit: true,
      }),
    ).toBeNull();
  });

  it("surfaces a missing workspace directory after provider and model readiness", () => {
    expect(validate({ workspaceDirectory: null })).toBe("Workspace directory not found");
  });
});
