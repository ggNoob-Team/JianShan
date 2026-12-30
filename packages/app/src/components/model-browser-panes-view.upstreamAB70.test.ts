import { describe, expect, it } from "vitest";
import {
  MODEL_PICKER_PROFILES_RAIL_KEY,
  createModelPickerState,
  modelPickerFoldKey,
  projectModelPicker,
  reduceModelPicker,
  resolveModelPickerKey,
  resolveModelPickerLayout,
  resolveModelPickerHeight,
  type ModelPickerInput,
} from "./model-browser-panes-view";
import type { NavigableProfileRow } from "./model-browser-view";
import type { ProviderSelectorProvider } from "@/provider-selection/provider-selection";

const profiles: NavigableProfileRow[] = [
  {
    id: "profile-fast",
    provider: "codex",
    name: "Fast profile",
    summary: "Quick",
  },
];

const providers: ProviderSelectorProvider[] = [
  {
    id: "codex",
    label: "Codex",
    modelSelection: {
      kind: "models",
      rows: [
        {
          favoriteKey: "codex:fast",
          provider: "codex",
          providerLabel: "Codex",
          modelId: "fast",
          modelLabel: "Fast",
          description: "Quick model",
        },
        {
          favoriteKey: "codex:legacy",
          provider: "codex",
          providerLabel: "Codex",
          modelId: "legacy",
          modelLabel: "Legacy",
          description: "Older",
          legacy: true,
        },
      ],
    },
  },
  {
    id: "claude",
    label: "Claude",
    modelSelection: { kind: "error", message: "Claude catalog unavailable" },
  },
];

function input(overrides: Partial<ModelPickerInput> = {}): ModelPickerInput {
  return {
    providers,
    profiles,
    canCreateProfile: true,
    selectedProvider: "codex",
    selectedModel: "fast",
    ...overrides,
  };
}

describe("model browser panes projection", () => {
  it("projects a two-pane rail, selected model, error grouping, and keyboard rail navigation", () => {
    const pickerInput = input();
    const state = createModelPickerState(pickerInput);
    const projection = projectModelPicker(pickerInput, state);

    expect(resolveModelPickerLayout(pickerInput)).toBe("twoPane");
    expect(projection.rail.map((item) => item.key)).toEqual([
      MODEL_PICKER_PROFILES_RAIL_KEY,
      "codex",
      "claude",
    ]);
    expect(projection.rail[2]).toMatchObject({
      kind: "provider",
      status: "error",
      startsErrorGroup: true,
    });
    expect(projection.pane.kind).toBe("provider");
    expect(projection.activeKey).toBe("model:codex:fast");

    const right = resolveModelPickerKey(
      pickerInput,
      { ...state, focus: "rail", railKey: MODEL_PICKER_PROFILES_RAIL_KEY },
      {
        event: {
          key: "ArrowRight",
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
        },
        focusedControlOwnsEnter: false,
      },
    );
    expect(right).toEqual({
      kind: "state",
      state: expect.objectContaining({ railKey: MODEL_PICKER_PROFILES_RAIL_KEY, focus: "list" }),
    });
  });

  it("filters models and profiles together, exposes no-match state, then restores browse state", () => {
    const pickerInput = input();
    const initial = createModelPickerState(pickerInput);
    const searched = reduceModelPicker(initial, { kind: "query", query: "legacy" });
    const searchProjection = projectModelPicker(pickerInput, searched);

    expect(searchProjection.pane.kind).toBe("search");
    expect(
      searchProjection.pane.items.some(
        (item) => item.kind === "model" && item.row.modelId === "legacy",
      ),
    ).toBe(true);
    expect(
      searchProjection.pane.items.some(
        (item) => item.kind === "model" && item.row.modelId === "fast",
      ),
    ).toBe(false);

    const noMatches = projectModelPicker(
      pickerInput,
      reduceModelPicker(initial, { kind: "query", query: "missing" }),
    );
    expect(noMatches.pane).toEqual({ kind: "noMatches", query: "missing", items: [] });

    const restored = reduceModelPicker(searched, { kind: "query", query: "" });
    expect(projectModelPicker(pickerInput, restored).pane.kind).toBe("provider");
  });

  it("toggles folded legacy models and selects model/profile/create actions through keyboard results", () => {
    const pickerInput = input();
    const initial = createModelPickerState(pickerInput);
    const folded = projectModelPicker(pickerInput, initial);
    const fold = folded.pane.items.find((item) => item.kind === "fold");
    expect(fold).toMatchObject({ key: modelPickerFoldKey("codex"), expanded: false });

    const expandedState = reduceModelPicker(initial, {
      kind: "toggleFold",
      providerId: "codex",
      expanded: true,
    });
    const expanded = projectModelPicker(pickerInput, expandedState);
    expect(
      expanded.pane.items.some((item) => item.kind === "model" && item.row.modelId === "legacy"),
    ).toBe(true);

    const modelKey = expanded.pane.items.find(
      (item) => item.kind === "model" && item.row.modelId === "fast",
    )?.key;
    if (!modelKey) throw new Error("Expected fast model row");
    const selected = resolveModelPickerKey(
      pickerInput,
      reduceModelPicker(expandedState, { kind: "activate", key: modelKey }),
      {
        event: { key: "Enter", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false },
        focusedControlOwnsEnter: false,
      },
    );
    expect(selected).toEqual({ kind: "selectModel", provider: "codex", modelId: "fast" });

    const profileInput = input({ providers: [providers[0]], profiles });
    const profileState = createModelPickerState(profileInput);
    const profileProjection = projectModelPicker(profileInput, profileState);
    const profileKey = profileProjection.pane.items.find((item) => item.kind === "profile")?.key;
    if (!profileKey) throw new Error("Expected profile row");
    expect(
      resolveModelPickerKey(
        profileInput,
        reduceModelPicker(profileState, { kind: "activate", key: profileKey }),
        {
          event: { key: "Enter", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false },
          focusedControlOwnsEnter: false,
        },
      ),
    ).toEqual({ kind: "applyProfile", profileId: "profile-fast" });
  });

  it("keeps layout height bounded and treats modified or text-owned keys as unclaimed", () => {
    const pickerInput = input({ providers: [providers[0]] });
    expect(resolveModelPickerHeight(pickerInput)).toBeGreaterThanOrEqual(220);
    expect(resolveModelPickerHeight(input())).toBe(392);
    const state = createModelPickerState(pickerInput);

    expect(
      resolveModelPickerKey(pickerInput, state, {
        event: { key: "ArrowDown", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false },
        focusedControlOwnsEnter: false,
      }),
    ).toBeNull();
    expect(
      resolveModelPickerKey(pickerInput, state, {
        event: { key: "Enter", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false },
        focusedControlOwnsEnter: true,
      }),
    ).toBeNull();
  });
});
