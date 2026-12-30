import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { describe, expect, test } from "vitest";
import { openAgentProfileForm, type AgentProfileFormModel } from "./internal/profile-form-model";
import { materializeAgentProfile, toAgentConfigApply } from "./internal/materialize-profile";

const CLAUDE: ProviderSnapshotEntry = {
  provider: "claude",
  status: "ready",
  enabled: true,
  label: "Claude Code",
  defaultModeId: "plan",
  modes: [{ id: "plan", label: "Plan" }],
  models: [
    {
      provider: "claude",
      id: "claude-opus-5",
      label: "Opus 5",
      isDefault: true,
      thinkingOptions: [
        { id: "think", label: "Think" },
        { id: "think-hard", label: "Think hard" },
      ],
    },
    {
      provider: "claude",
      id: "claude-haiku-4-5",
      label: "Haiku 4.5",
      thinkingOptions: [{ id: "think", label: "Think" }],
    },
  ],
};

function openWithCatalog(
  snapshot: Parameters<typeof openAgentProfileForm>[0],
): AgentProfileFormModel {
  const model = openAgentProfileForm(snapshot);
  model.applyProviderCatalog([CLAUDE]);
  return model;
}

function selectClaude(model: AgentProfileFormModel): void {
  model.setProvider("claude", { label: "Claude Code" });
}

function optionValues(options: readonly { value: string }[]): string[] {
  return options.map((option) => option.value);
}

describe("agent profile form recovery workflow", () => {
  test("ignores a late feature response from the previous model request", () => {
    const model = openWithCatalog({ mode: "create" });
    model.setName("UI work");
    selectClaude(model);

    const opusRequestKey = model.getState().controlsRequestKey ?? "";
    model.applyControls(opusRequestKey, {
      controls: [{ type: "toggle", key: "opusOnly", label: "Opus only" }],
      options: {},
    });
    model.setOption("opusOnly", true);

    model.setModel("claude-haiku-4-5", { label: "Haiku 4.5" });
    const haikuRequestKey = model.getState().controlsRequestKey ?? "";
    expect(haikuRequestKey).not.toBe(opusRequestKey);
    expect(model.getState().controlsResolution).toBe("pending");

    model.applyControls(opusRequestKey, {
      controls: [{ type: "toggle", key: "lateOpusOnly", label: "Late Opus only" }],
      options: {},
    });

    expect(model.getState().controlsResolution).toBe("pending");
    expect(model.getState().controls).toEqual([
      { type: "toggle", key: "opusOnly", label: "Opus only" },
    ]);
    expect(model.getState().optionEdits).toEqual({ opusOnly: true });

    model.applyControls(haikuRequestKey, {
      controls: [{ type: "toggle", key: "haikuOnly", label: "Haiku only" }],
      options: { opusOnly: true },
    });
    model.applyControls(model.getState().controlsRequestKey ?? "", {
      controls: [{ type: "toggle", key: "haikuOnly", label: "Haiku only" }],
      options: { opusOnly: true },
    });

    expect(model.getState().controlsResolution).toBe("complete");
    expect(model.getState().controls).toEqual([
      { type: "toggle", key: "haikuOnly", label: "Haiku only" },
    ]);
    expect(model.getState().optionEdits).toEqual({ opusOnly: true });
    expect(model.getState().submitValue).toEqual({
      name: "UI work",
      provider: "claude",
      model: "claude-haiku-4-5",
      modeId: "plan",
      thinkingOptionId: "think",
      options: {},
      systemPrompt: "",
    });
  });

  test("keeps the current request pending when an older feature request fails", () => {
    const model = openWithCatalog({ mode: "create" });
    selectClaude(model);
    const opusRequestKey = model.getState().controlsRequestKey ?? "";

    model.setModel("claude-haiku-4-5", { label: "Haiku 4.5" });
    const haikuRequestKey = model.getState().controlsRequestKey ?? "";

    model.applyControlsUnavailable(opusRequestKey);

    expect(model.getState().controlsRequestKey).toBe(haikuRequestKey);
    expect(model.getState().controlsResolution).toBe("pending");
    expect(model.getState().controls).toEqual([]);

    model.applyControlsUnavailable(haikuRequestKey);

    expect(model.getState().controlsResolution).toBe("complete");
    expect(model.getState().controls).toEqual([]);
    expect(model.getState().disclosure.showControlsField).toBe(false);
  });

  test("keeps a stored thinking selection readable when the catalog no longer offers it", () => {
    const model = openWithCatalog({
      mode: "edit",
      profile: {
        id: "profile-legacy",
        name: "Legacy profile",
        provider: "claude",
        model: "claude-haiku-4-5",
        modeId: "plan",
        thinkingOptionId: "think-hard",
      },
    });
    const state = model.getState();

    expect(optionValues(state.thinkingOptions)).toEqual(["think"]);
    expect(state.thinkingOptionId).toBe("think-hard");
    expect(state.thinkingDisplay).toEqual({ label: "think-hard" });
    expect(state.disclosure.showThinkingField).toBe(true);
    expect(state.submitValue).toEqual({
      name: "Legacy profile",
      provider: "claude",
      model: "claude-haiku-4-5",
      modeId: "plan",
      thinkingOptionId: "think-hard",
      options: {},
      systemPrompt: "",
    });
  });

  test("allows a failed save to be dismissed before retrying", () => {
    const model = openWithCatalog({ mode: "create" });
    model.setName("UI work");
    selectClaude(model);
    model.setSubmitError("Unable to save profile");
    model.setSubmitting(true);

    expect(model.getState().submitError).toBe("Unable to save profile");
    expect(model.getState().canSubmit).toBe(false);

    model.setSubmitError(null);
    model.setSubmitting(false);

    expect(model.getState().submitError).toBeNull();
    expect(model.getState().canSubmit).toBe(true);
    expect(model.getState().submitValue).toEqual({
      name: "UI work",
      provider: "claude",
      model: "claude-opus-5",
      modeId: "plan",
      thinkingOptionId: "think",
      options: {},
      systemPrompt: "",
    });
  });
});

describe("agent profile materialization workflow", () => {
  test("trims selections while preserving explicit false-like feature values", () => {
    const materialized = materializeAgentProfile({
      id: "profile-1",
      name: "UI work",
      provider: " claude ",
      model: "  ",
      modeId: " plan ",
      thinkingOptionId: " think ",
      options: { enabled: false, attempts: 0, label: "" },
    });

    expect(materialized).toEqual({
      provider: "claude",
      modelId: "",
      modeId: "plan",
      thinkingOptionId: "think",
      systemPrompt: "",
      options: { enabled: false, attempts: 0, label: "" },
    });
    expect(toAgentConfigApply(materialized)).toEqual({
      modeId: "plan",
      thinkingOptionId: "think",
      options: { enabled: false, attempts: 0, label: "" },
    });
  });
});
