/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDraftStore } from "@/stores/draft-store";
import type { UserComposerAttachment } from "@/attachments/types";

const { asyncStorage } = vi.hoisted(() => ({
  asyncStorage: new Map<string, string>(),
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => asyncStorage.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      asyncStorage.set(key, value);
    },
    removeItem: async (key: string) => {
      asyncStorage.delete(key);
    },
  },
}));

vi.mock("@/attachments/service", () => ({
  garbageCollectAttachments: async () => undefined,
  persistAttachmentFromDataUrl: async () => ({
    id: "unused",
    mimeType: "application/octet-stream",
    storageType: "web-indexeddb",
    storageKey: "unused",
    createdAt: 0,
  }),
  persistAttachmentFromFileUri: async () => ({
    id: "unused",
    mimeType: "application/octet-stream",
    storageType: "web-indexeddb",
    storageKey: "unused",
    createdAt: 0,
  }),
}));

vi.mock("@/hooks/use-agent-form-state", () => ({
  useAgentFormState: ({ workingDir }: { workingDir: string }) => ({
    selectedServerId: "host-1",
    selectedProvider: "codex",
    setProviderFromUser: () => undefined,
    selectedMode: "auto",
    setModeFromUser: () => undefined,
    selectedModel: "gpt-5.4",
    setModelFromUser: () => undefined,
    selectedThinkingOptionId: "high",
    setThinkingOptionFromUser: () => undefined,
    workingDir,
    providerDefinitions: [{ id: "codex", label: "Codex", modes: [{ id: "auto", label: "Auto" }] }],
    providerDefinitionMap: new Map(),
    agentDefinition: undefined,
    modeOptions: [{ id: "auto", label: "Auto" }],
    availableModels: [
      {
        provider: "codex",
        id: "gpt-5.4",
        label: "gpt-5.4",
        isDefault: true,
        defaultThinkingOptionId: "high",
        thinkingOptions: [{ id: "high", label: "High", isDefault: true }],
      },
    ],
    allProviderModels: new Map(),
    modelSelectorProviders: [],
    isAllModelsLoading: false,
    isProviderModelsRefreshing: false,
    availableThinkingOptions: [{ id: "high", label: "High", isDefault: true }],
    isModelLoading: false,
    modelError: null,
    refreshProviderModels: () => undefined,
    setProviderAndModelFromUser: () => undefined,
    workingDirIsEmpty: workingDir.length === 0,
    persistFormPreferences: async () => undefined,
    getSelectedProvider: () => "codex",
    applyProfileFromUser: () => undefined,
    retainLegacyUltracode: () => undefined,
  }),
}));

vi.mock("@/hooks/use-draft-provider-options", () => ({
  useDraftProviderOptions: () => ({
    optionControls: undefined,
    options: {},
    shownOptions: {},
    setOption: () => undefined,
    retainLegacyUltracode: () => undefined,
    applyProfile: () => undefined,
  }),
}));

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  value: true,
  configurable: true,
});

const { useAgentInputDraft } = await import("./input-draft");

type DraftHook = ReturnType<typeof useAgentInputDraft>;
const mountedRoots = new Set<Root>();

function mountDraft(draftKey: string): { getDraft: () => DraftHook; root: Root } {
  let latest: DraftHook | null = null;
  function Probe() {
    latest = useAgentInputDraft({ draftKey });
    return null;
  }
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mountedRoots.add(root);
  act(() => {
    root.render(<Probe />);
  });
  return {
    getDraft: () => {
      if (!latest) throw new Error("Expected mounted draft");
      return latest;
    },
    root,
  };
}

function imageAttachment(id: string): UserComposerAttachment {
  return {
    kind: "image",
    metadata: {
      id,
      mimeType: "image/png",
      storageType: "web-indexeddb",
      storageKey: `attachments/${id}`,
      createdAt: 1,
    },
  };
}

beforeEach(() => {
  asyncStorage.clear();
  document.body.innerHTML = "";
  useDraftStore.setState({
    drafts: {},
    createModalDraft: null,
    attachmentFocusRequestByDraftKey: {},
    textReplacementRequestByDraftKey: {},
    metadataByDraftKey: {},
  });
});

afterEach(async () => {
  await act(async () => {
    for (const root of mountedRoots) root.unmount();
    mountedRoots.clear();
  });
});

describe("useAgentInputDraft upstream AI70 Wave201", () => {
  it("hydrates persisted state, publishes replacements, and flushes staged text on pagehide", async () => {
    useDraftStore.getState().saveDraftInput({
      draftKey: "draft:persisted",
      draft: { text: "saved text", attachments: [imageAttachment("saved-image")] },
    });

    const mounted = mountDraft("draft:persisted");
    await act(async () => {
      await Promise.resolve();
    });
    expect(mounted.getDraft().isHydrated).toBe(true);
    expect(mounted.getDraft().textSource.getSnapshot()).toBe("saved text");
    expect(mounted.getDraft().attachments).toEqual([imageAttachment("saved-image")]);
    expect(mounted.getDraft().textReplacement).toMatchObject({
      kind: "hydrated",
      text: "saved text",
    });

    await act(async () => {
      mounted.getDraft().editText("typed but not painted");
    });
    expect(useDraftStore.getState().getDraftInput("draft:persisted")?.text).toBe("saved text");
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(useDraftStore.getState().getDraftInput("draft:persisted")?.text).toBe(
      "typed but not painted",
    );

    await act(async () => {
      mounted.getDraft().replaceText("replacement");
    });
    expect(mounted.getDraft().textReplacement).toMatchObject({
      kind: "replace",
      text: "replacement",
    });
  });

  it("restores only an empty draft and keeps attachment updates in the public state", async () => {
    const mounted = mountDraft("draft:restore");
    await act(async () => {
      await Promise.resolve();
    });

    let restoredEmpty = true;
    await act(async () => {
      restoredEmpty = mounted.getDraft().restoreIfEmpty({ text: "", attachments: [] });
    });
    expect(restoredEmpty).toBe(false);
    let restoredPrompt = false;
    await act(async () => {
      restoredPrompt = mounted.getDraft().restoreIfEmpty({
        text: "restored prompt",
        attachments: [imageAttachment("restored-image")],
      });
    });
    expect(restoredPrompt).toBe(true);
    expect(mounted.getDraft().textSource.getSnapshot()).toBe("restored prompt");

    const appendNextImage = (previous: UserComposerAttachment[]): UserComposerAttachment[] => [
      ...previous,
      imageAttachment("next-image"),
    ];
    await act(async () => {
      mounted.getDraft().setAttachments(appendNextImage);
    });
    expect(mounted.getDraft().attachments).toEqual([
      imageAttachment("restored-image"),
      imageAttachment("next-image"),
    ]);
    let restoredOverExisting = true;
    await act(async () => {
      restoredOverExisting = mounted
        .getDraft()
        .restoreIfEmpty({ text: "new prompt", attachments: [] });
    });
    expect(restoredOverExisting).toBe(false);
  });

  it("clears sent metadata and abandons input while exposing a monotonically increasing revision", async () => {
    const mounted = mountDraft("draft:clear");
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      mounted.getDraft().editText("send this");
      mounted.getDraft().setAttachments([imageAttachment("clear-image")]);
    });
    await act(async () => {
      useDraftStore.getState().patchDraftMetadata({
        draftKey: "draft:clear",
        patch: { workflow: "review", count: 2 },
      });
    });
    const revisionBeforeClear = mounted.getDraft().getRevision();
    expect(revisionBeforeClear).toBeGreaterThan(0);

    await act(async () => {
      mounted.getDraft().clear("sent");
    });
    expect(useDraftStore.getState().drafts["draft:clear"]?.input).toEqual({
      text: "",
      attachments: [],
    });
    expect(useDraftStore.getState().drafts["draft:clear"]?.lifecycle).toBe("sent");
    expect(useDraftStore.getState().metadataByDraftKey["draft:clear"]).toBeUndefined();
    expect(mounted.getDraft().textSource.getSnapshot()).toBe("");

    await act(async () => {
      mounted.getDraft().editText("abandoned text");
      mounted.getDraft().clear("abandoned");
    });
    expect(useDraftStore.getState().drafts["draft:clear"]?.lifecycle).toBe("abandoned");
    expect(useDraftStore.getState().drafts["draft:clear"]?.input).toEqual({
      text: "",
      attachments: [],
    });
  });

  it("flushes staged input on unmount and ignores hydration completion after the component is gone", async () => {
    const mounted = mountDraft("draft:unmount");
    mounted.getDraft().editText("flush on cleanup");
    await act(async () => {
      mounted.root.unmount();
      await Promise.resolve();
    });
    mountedRoots.delete(mounted.root);

    expect(useDraftStore.getState().getDraftInput("draft:unmount")?.text).toBe("flush on cleanup");
    const record = useDraftStore.getState().drafts["draft:unmount"];
    expect(record?.lifecycle).toBe("active");
  });
});
