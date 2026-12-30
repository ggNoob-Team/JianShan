/** @vitest-environment jsdom */

import { act, renderHook } from "@testing-library/react";
import type {
  AgentModelDefinition,
  AgentMode,
  ProviderSnapshotEntry,
} from "@getpaseo/protocol/agent-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FormPreferenceUpdate } from "@/create-agent-preferences/service";
import type { FormPreferences } from "@/create-agent-preferences/preferences";

const mocks = vi.hoisted(() => {
  const updatePreferences = vi.fn();
  return {
    connected: true,
    preferences: {
      preferences: {} as FormPreferences,
      isLoading: true,
      updatePreferences,
    },
    snapshot: {
      entries: undefined as ProviderSnapshotEntry[] | undefined,
      isLoading: true,
      isRefreshing: false,
      error: null as string | null,
      refresh: vi.fn(async () => undefined),
      refetchIfStale: vi.fn(),
    },
  };
});

vi.mock("./use-form-preferences", async () => {
  const actual =
    await vi.importActual<typeof import("./use-form-preferences")>("./use-form-preferences");
  return {
    ...actual,
    useFormPreferences: () => mocks.preferences,
  };
});

vi.mock("./use-providers-snapshot", () => ({
  useProvidersSnapshot: () => mocks.snapshot,
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeIsConnected: () => mocks.connected,
}));

import { useAgentFormState } from "./use-agent-form-state";

const buildMode: AgentMode = { id: "build", label: "Build" };
const reviewMode: AgentMode = { id: "review", label: "Review" };
const fastThinking = { id: "fast", label: "Fast" };
const deepThinking = { id: "deep", label: "Deep" };

const fastModel: AgentModelDefinition = {
  provider: "codex",
  id: "gpt-5.4",
  label: "GPT-5.4",
  isDefault: true,
  thinkingOptions: [fastThinking, deepThinking],
  defaultThinkingOptionId: "fast",
};

const newerModel: AgentModelDefinition = {
  provider: "codex",
  id: "gpt-5.5",
  label: "GPT-5.5",
  thinkingOptions: [deepThinking],
  defaultThinkingOptionId: "deep",
};

function codexEntry(
  status: ProviderSnapshotEntry["status"] = "ready",
  models: AgentModelDefinition[] = [fastModel, newerModel],
): ProviderSnapshotEntry {
  return {
    provider: "codex",
    status,
    enabled: true,
    label: "Codex",
    description: "Codex provider",
    defaultModeId: "build",
    modes: [buildMode, reviewMode],
    models,
  };
}

function applyPreferenceUpdate(update: FormPreferenceUpdate): FormPreferences {
  const current = mocks.preferences.preferences;
  const next = typeof update === "function" ? update(current) : { ...current, ...update };
  mocks.preferences.preferences = next;
  return next;
}

function configureLoadedAdapters(preferences: FormPreferences = {}) {
  mocks.preferences.preferences = preferences;
  mocks.preferences.isLoading = false;
  mocks.snapshot.entries = [codexEntry()];
  mocks.snapshot.isLoading = false;
  mocks.preferences.updatePreferences.mockImplementation(async (update: FormPreferenceUpdate) => {
    return applyPreferenceUpdate(update);
  });
}

function useForm(
  initialValues?: {
    provider?: "codex";
    modeId?: string;
    model?: string;
    thinkingOptionId?: string;
  },
  workingDir = "/repo",
) {
  return useAgentFormState({
    serverId: "host-1",
    workingDir,
    initialValues,
  });
}

beforeEach(() => {
  mocks.connected = true;
  mocks.preferences.preferences = {};
  mocks.preferences.isLoading = true;
  mocks.preferences.updatePreferences.mockReset();
  mocks.preferences.updatePreferences.mockImplementation(async (update: FormPreferenceUpdate) => {
    return applyPreferenceUpdate(update);
  });
  mocks.snapshot.entries = undefined;
  mocks.snapshot.isLoading = true;
  mocks.snapshot.isRefreshing = false;
  mocks.snapshot.error = null;
  mocks.snapshot.refresh.mockReset();
  mocks.snapshot.refresh.mockResolvedValue(undefined);
  mocks.snapshot.refetchIfStale.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("useAgentFormState lane AC70", () => {
  it("moves from loading to a resolved initial selection when preferences and models arrive", () => {
    const { result, rerender } = renderHook(() =>
      useForm({ provider: "codex", modeId: "build", model: "gpt-5.4" }),
    );

    expect(result.current.selectedProvider).toBeNull();
    expect(result.current.selectedModel).toBe("");
    expect(result.current.isModelLoading).toBe(true);
    expect(result.current.isAllModelsLoading).toBe(true);
    expect(result.current.availableModels).toEqual([]);

    configureLoadedAdapters();
    rerender();

    expect(result.current.selectedProvider).toBe("codex");
    expect(result.current.selectedMode).toBe("build");
    expect(result.current.selectedModel).toBe("gpt-5.4");
    expect(result.current.selectedThinkingOptionId).toBe("fast");
    expect(result.current.modeOptions).toEqual([buildMode, reviewMode]);
    expect(result.current.availableModels).toEqual([fastModel, newerModel]);
    expect(result.current.availableThinkingOptions).toEqual([fastThinking, deepThinking]);
    expect(result.current.isModelLoading).toBe(false);
    expect(result.current.isAllModelsLoading).toBe(false);
    expect(result.current.modelError).toBeNull();
  });

  it("exposes working-directory validation and does not persist an unselected form", async () => {
    configureLoadedAdapters();
    const { result, rerender } = renderHook(() => useForm(undefined, "   "));
    rerender();

    expect(result.current.workingDirIsEmpty).toBe(true);
    expect(result.current.selectedProvider).toBeNull();

    await act(async () => {
      await result.current.persistFormPreferences();
    });

    expect(mocks.preferences.updatePreferences).not.toHaveBeenCalled();

    result.current.setProviderAndModelFromUser("provider-not-in-snapshot", "model");
    expect(result.current.selectedProvider).toBeNull();
    expect(mocks.preferences.updatePreferences).not.toHaveBeenCalled();
  });

  it("keeps user edits, normalizes model selection, and saves the complete selection", async () => {
    configureLoadedAdapters();
    const { result, rerender } = renderHook(() =>
      useForm({ provider: "codex", modeId: "build", model: "gpt-5.4" }),
    );
    rerender();

    await act(async () => {
      result.current.setModeFromUser("review");
      result.current.setModelFromUser("  gpt-5.5  ");
      result.current.setThinkingOptionFromUser("deep");
      await Promise.resolve();
    });

    expect(result.current.selectedProvider).toBe("codex");
    expect(result.current.selectedMode).toBe("review");
    expect(result.current.selectedModel).toBe("gpt-5.5");
    expect(result.current.selectedThinkingOptionId).toBe("deep");

    mocks.preferences.updatePreferences.mockClear();
    await act(async () => {
      await result.current.persistFormPreferences();
    });

    expect(mocks.preferences.updatePreferences).toHaveBeenCalledTimes(1);
    expect(mocks.preferences.preferences).toEqual({
      provider: "codex",
      providerPreferences: {
        codex: {
          model: "gpt-5.5",
          mode: "review",
          thinkingByModel: { "gpt-5.5": "deep" },
        },
      },
    });
  });

  it("keeps form state after a failed save and permits a successful retry", async () => {
    configureLoadedAdapters();
    const { result, rerender } = renderHook(() =>
      useForm({ provider: "codex", modeId: "build", model: "gpt-5.4" }),
    );
    rerender();

    mocks.preferences.updatePreferences.mockImplementationOnce(() =>
      Promise.reject(new Error("storage unavailable")),
    );

    await expect(
      act(async () => {
        await result.current.persistFormPreferences();
      }),
    ).rejects.toThrow("storage unavailable");

    expect(result.current.selectedProvider).toBe("codex");
    expect(result.current.selectedModel).toBe("gpt-5.4");
    expect(mocks.preferences.updatePreferences).toHaveBeenCalledTimes(1);

    mocks.preferences.updatePreferences.mockImplementationOnce(
      async (update: FormPreferenceUpdate) => {
        return applyPreferenceUpdate(update);
      },
    );

    await act(async () => {
      await result.current.persistFormPreferences();
    });

    expect(mocks.preferences.preferences).toEqual({
      provider: "codex",
      providerPreferences: {
        codex: { model: "gpt-5.4", mode: "build", thinkingByModel: { "gpt-5.4": "fast" } },
      },
    });
  });

  it("does not let preferences that finish after an edit replace the edited provider and model", async () => {
    mocks.snapshot.entries = [codexEntry()];
    mocks.snapshot.isLoading = false;
    mocks.preferences.isLoading = true;
    const { result, rerender } = renderHook(() =>
      useForm({ provider: "codex", modeId: "build", model: "gpt-5.4" }),
    );

    await act(async () => {
      result.current.setProviderAndModelFromUser("codex", "gpt-5.5");
      await Promise.resolve();
    });
    expect(result.current.selectedProvider).toBe("codex");
    expect(result.current.selectedModel).toBe("gpt-5.5");

    mocks.preferences.preferences = {
      provider: "codex",
      providerPreferences: { codex: { model: "gpt-5.4", mode: "build" } },
    };
    mocks.preferences.isLoading = false;
    rerender();

    expect(result.current.selectedProvider).toBe("codex");
    expect(result.current.selectedModel).toBe("gpt-5.5");
  });
});
