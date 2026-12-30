// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useCallback, useState, type KeyboardEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentProfilePicker, AgentProfilePickerRow, AgentProfileSeed } from "@/agent-profiles";
import { OverlayLayerProvider } from "@/lib/overlay-root";
import {
  buildSelectorProvider,
  type ProviderSelectorProvider,
} from "@/provider-selection/provider-selection";
import { useProviderSettingsStore } from "@/stores/provider-settings-store";
import { InlineHeaderView } from "./adaptive-modal-sheet";
import { ModelBrowser, useModelBrowser } from "./model-browser";

vi.mock("@/agent-profiles", () => ({ AgentProfileGlyph: () => null }));

const codex = buildSelectorProvider({
  provider: "codex",
  label: "Codex",
  enabled: true,
  status: "ready",
  models: [
    { provider: "codex", id: "swift", label: "Swift", description: "Small edits" },
    { provider: "codex", id: "deep", label: "Deep", description: "Extended reasoning" },
    { provider: "codex", id: "draft", label: "Draft", description: "Fast suggestions" },
  ],
});
const claude = buildSelectorProvider({
  provider: "claude",
  label: "Claude",
  enabled: true,
  status: "ready",
  models: [
    { provider: "claude", id: "swift", label: "Swift", description: "Rapid review" },
    { provider: "claude", id: "atlas", label: "Atlas", description: "Large codebases" },
  ],
});
function profile(
  id: string,
  name: string,
  provider: string,
  modelId: string,
  summary: string,
): AgentProfilePickerRow {
  return { id, name, provider, modelId, summary, icon: "", color: "" };
}
const audit = profile("audit", "Audit notes", "codex", "deep", "Codex · Deep · Read only");
const writing = profile("writing", "Swift writing", "claude", "swift", "Claude · Swift · Precise");

function callbacks() {
  return {
    onSelect: vi.fn<(provider: string, modelId: string) => void>(),
    onRetryProvider: vi.fn<(provider: string) => void>(),
    onApplyProfile: vi.fn<(id: string) => void>(),
    onEditProfiles: vi.fn<() => void>(),
    onCreateProfile: vi.fn<(seed: AgentProfileSeed) => void>(),
    onEditProfile: vi.fn<(id: string) => void>(),
  };
}
interface BrowserProps {
  providers: ProviderSelectorProvider[];
  selectedProvider?: string;
  selectedModel?: string;
  profiles?: AgentProfilePicker | null;
  serverId?: string | null;
  isRetryingProvider?: boolean;
  autoFocusSearch?: boolean;
  handlers: ReturnType<typeof callbacks>;
}

// The parent supplies the sheet lifecycle and forwards its keyboard contract.
// Both the header and the list read the same real browser hook on every render.
function Browser({
  providers,
  selectedProvider = "",
  selectedModel = "",
  profiles = null,
  serverId = "workstation",
  isRetryingProvider = false,
  autoFocusSearch = false,
  handlers,
}: BrowserProps) {
  const [visible, setVisible] = useState(false);
  const state = useModelBrowser({
    providers,
    selectedProvider,
    selectedModel,
    profiles,
    serverId,
    autoFocusSearch,
    isLoading: false,
  });
  const { prepareToOpen, reset, keyboard } = state;
  const open = useCallback(() => {
    prepareToOpen();
    setVisible(true);
  }, [prepareToOpen]);
  const close = useCallback(() => {
    setVisible(false);
    reset();
  }, [reset]);
  const handleKey = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (keyboard.keys.includes(event.key) && keyboard.onKeyDown(event)) event.preventDefault();
    },
    [keyboard],
  );
  return (
    <OverlayLayerProvider layer={30}>
      <div role="dialog" aria-label="Model settings" onKeyDownCapture={handleKey}>
        {visible ? (
          <>
            <button type="button" onClick={close}>
              Close
            </button>
            <InlineHeaderView header={state.header} />
            <ModelBrowser state={state} {...handlers} isRetryingProvider={isRetryingProvider} />
          </>
        ) : (
          <button type="button" onClick={open}>
            Open: {state.triggerLabel}
          </button>
        )}
      </div>
    </OverlayLayerProvider>
  );
}

function mount(
  input: Partial<Omit<BrowserProps, "handlers" | "profiles">> & {
    rows?: AgentProfilePickerRow[];
  } = {},
) {
  const handlers = callbacks();
  const { rows, ...settings } = input;
  const props: BrowserProps = {
    providers: [codex, claude],
    ...settings,
    handlers,
    profiles: rows ? { rows, target: "agent", applyProfile: handlers.onApplyProfile } : null,
  };
  const view = render(<Browser {...props} />);
  fireEvent.click(screen.getByRole("button", { name: /^Open:/ }));
  function update(changes: Partial<BrowserProps>) {
    Object.assign(props, changes);
    view.rerender(<Browser {...props} />);
  }
  return { ...handlers, update };
}
function click(id: string) {
  fireEvent.click(screen.getByTestId(id));
}
function search(text: string) {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
}
function key(value: string, modifiers: KeyboardEventInit = {}) {
  const target =
    document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : screen.getByRole("dialog");
  return !fireEvent.keyDown(target, { key: value, code: value, ...modifiers });
}
function active(id: string) {
  expect(screen.getByTestId(id).getAttribute("data-active")).toBe("true");
}

afterEach(() => {
  cleanup();
  useProviderSettingsStore.setState(useProviderSettingsStore.getInitialState(), true);
});

describe("mounted model browser and its search header", () => {
  it("opens on the selected model, restores the provider on back and distinguishes row focus from the checkmark", () => {
    const { onSelect } = mount({ selectedProvider: "codex", selectedModel: "deep" });
    expect(screen.getByPlaceholderText("Search models...")).toBe(
      screen.getByTestId("model-search-input"),
    );
    active("model-row-codex-deep");
    expect(screen.getByTestId("model-row-codex-deep").getAttribute("aria-selected")).toBe("true");
    expect(key("ArrowDown")).toBe(true);
    active("model-row-codex-draft");
    expect(screen.getByTestId("model-row-codex-draft").getAttribute("aria-selected")).toBe("false");
    expect(key("Backspace")).toBe(true);
    active("model-provider-codex");
    expect(screen.getByTestId("model-provider-codex").textContent).toContain("3 models");
    expect(key("ArrowDown")).toBe(true);
    expect(key("ArrowRight")).toBe(true);
    expect(screen.getByText("Claude").textContent).toBe("Claude");
    active("model-row-claude-swift");
    expect(key("ArrowLeft")).toBe(true);
    active("model-provider-claude");
    expect(key("Enter")).toBe(true);
    expect(key("ArrowUp")).toBe(true);
    active("model-row-claude-atlas");
    expect(key("Enter", { ctrlKey: true })).toBe(false);
    expect(onSelect).not.toHaveBeenCalled();
    expect(key("Enter")).toBe(true);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("claude", "atlas");
  });

  it("searches across same-id models and profiles, distinguishes their providers and resets selection after clearing the query", () => {
    const { onApplyProfile, onSelect } = mount({
      rows: [audit, writing],
      selectedProvider: "codex",
      selectedModel: "swift",
    });
    expect(screen.getByPlaceholderText("Search all models...")).toBe(
      screen.getByTestId("model-search-all-input"),
    );
    search("   SWIFT   ");
    active("model-profile-row-writing");
    expect(screen.queryByTestId("model-profile-row-audit")).toBeNull();
    expect(screen.getByTestId("model-row-codex-swift").textContent).toContain(
      "Codex · Small edits",
    );
    expect(screen.getByTestId("model-row-claude-swift").textContent).toContain(
      "Claude · Rapid review",
    );
    expect(screen.getByTestId("model-row-codex-swift").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("model-row-claude-swift").getAttribute("aria-selected")).toBe(
      "false",
    );
    expect(key("Enter")).toBe(true);
    expect(onApplyProfile).toHaveBeenCalledExactlyOnceWith("writing");
    expect(onSelect).not.toHaveBeenCalled();
    click("model-row-claude-swift");
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("claude", "swift");
    search("  zzmissing99  ");
    expect(screen.getByTestId("model-search-empty").textContent).toBe(
      'No models match "zzmissing99"',
    );
    expect(key("Enter")).toBe(false);
    search("read only");
    expect(screen.queryByText("Models")).toBeNull();
    click("model-profile-row-audit");
    expect(onApplyProfile.mock.calls).toEqual([["writing"], ["audit"]]);
    search("");
    active("model-profile-row-audit");
    expect(screen.getByTestId("model-provider-claude").textContent).toContain("2 models");
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("leaves editing keys to provider search, clears it on Back and drops the old keyboard binding while closed", () => {
    const { onSelect } = mount({ selectedProvider: "claude", selectedModel: "atlas" });
    search("swift");
    active("model-row-claude-swift");
    expect(key("ArrowLeft")).toBe(false);
    expect(key("Backspace")).toBe(false);
    expect(screen.queryByTestId("model-row-codex-swift")).toBeNull();
    click("sheet-header-back");
    expect(screen.getByDisplayValue("")).toBe(screen.getByTestId("model-search-all-input"));
    active("model-provider-claude");
    search("deep");
    active("model-row-codex-deep");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByRole("button", { name: "Open: Atlas" }).textContent).toBe("Open: Atlas");
    expect(key("Enter")).toBe(false);
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Open: Atlas" }));
    active("model-row-claude-atlas");
    expect(screen.getByDisplayValue("")).toBe(screen.getByTestId("model-search-input"));
    expect(key("Enter")).toBe(true);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("claude", "atlas");
  });

  it("keeps the failed provider open through retry and loading, then selects from the recovered catalog", () => {
    const failed: ProviderSelectorProvider = {
      id: "claude",
      label: "Claude",
      modelSelection: { kind: "error", message: "Adapter is disabled" },
    };
    const pending: ProviderSelectorProvider = {
      id: "claude",
      label: "Claude",
      modelSelection: { kind: "loading" },
    };
    const { onRetryProvider, onSelect, update } = mount({ providers: [codex, failed] });
    expect(screen.getByTestId("model-provider-claude").textContent).toContain("Error");
    click("model-provider-claude");
    expect(screen.getByText("Adapter is disabled").textContent).toBe("Adapter is disabled");
    expect(key("Enter")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    update({ isRetryingProvider: true });
    const busy = screen.getByRole("button", { name: "Retrying..." });
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(busy);
    expect(onRetryProvider).toHaveBeenCalledExactlyOnceWith("claude");
    update({ providers: [codex, pending] });
    expect(screen.getByText("Loading").textContent).toBe("Loading");
    expect(screen.queryByText("Adapter is disabled")).toBeNull();
    expect(key("Enter")).toBe(false);
    update({ providers: [codex, claude], isRetryingProvider: false });
    expect(screen.queryByText("Loading")).toBeNull();
    search("atlas");
    expect(key("Enter")).toBe(true);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("claude", "atlas");
  });

  it("keeps profile creation, single profile editing and shared model management distinct from picking a model", () => {
    const reviewer = profile("review", "Peer review", "codex", "swift", "Codex · Swift · Check");
    const planner = profile("plan", "Plan changes", "codex", "swift", "Codex · Swift · Plan");
    const { onSelect, onCreateProfile, onEditProfile, onEditProfiles, onApplyProfile } = mount({
      rows: [audit, reviewer, planner, writing],
    });
    click("model-provider-codex");
    expect(screen.queryByTestId("model-profile-row-writing")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Create profile from this model" }));
    expect(onCreateProfile).toHaveBeenCalledExactlyOnceWith({
      provider: "codex",
      modelId: "draft",
      name: "Draft",
    });
    fireEvent.click(screen.getByRole("button", { name: "Edit Audit notes" }));
    expect(onEditProfile).toHaveBeenCalledExactlyOnceWith("audit");
    fireEvent.click(screen.getByRole("button", { name: "Edit profiles (2)" }));
    expect(onEditProfiles).toHaveBeenCalledTimes(1);
    click("model-profiles-edit");
    expect(onEditProfiles).toHaveBeenCalledTimes(2);
    expect(onSelect).not.toHaveBeenCalled();
    expect(onApplyProfile).not.toHaveBeenCalled();
    click("model-row-codex-deep");
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("codex", "deep");
  });

  it("keeps a single provider scoped, enables settings only once a host is assigned and routes them above the opening sheet", () => {
    const { update, onSelect } = mount({ providers: [codex], serverId: null });
    expect(screen.queryByTestId("sheet-header-back")).toBeNull();
    expect(key("Backspace")).toBe(false);
    const settings = screen.getByRole("button", { name: "Open Codex settings" });
    expect(settings.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(settings);
    expect(useProviderSettingsStore.getState().visible).toBe(false);
    update({ serverId: "laptop" });
    click("selector-header-settings-codex");
    expect(useProviderSettingsStore.getState()).toMatchObject({
      visible: true,
      serverId: "laptop",
      provider: "codex",
      overlayParentLayer: 30,
    });
    expect(onSelect).not.toHaveBeenCalled();
    update({ providers: [] });
    expect(screen.getByText("No models match your search").textContent).toBe(
      "No models match your search",
    );
    expect(key("Enter")).toBe(false);
    update({ providers: [codex] });
    active("model-row-codex-swift");
    expect(key("Enter")).toBe(true);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("codex", "swift");
  });

  it("lets a focused secondary action own Enter until an arrow reclaims search and activates a model", () => {
    const { onSelect, onEditProfiles } = mount({
      providers: [codex],
      rows: [],
      autoFocusSearch: true,
    });
    expect(document.activeElement).toBe(screen.getByTestId("model-search-input"));
    active("model-profiles-empty");
    expect(key("Enter")).toBe(true);
    expect(onEditProfiles).toHaveBeenCalledTimes(1);
    const settings = screen.getByTestId("selector-header-settings-codex");
    act(() => settings.focus());
    expect(document.activeElement).toBe(settings);
    expect(key("Enter")).toBe(false);
    expect(onEditProfiles).toHaveBeenCalledTimes(1);
    expect(key("ArrowDown")).toBe(true);
    expect(document.activeElement).toBe(screen.getByTestId("model-search-input"));
    active("model-row-codex-swift");
    expect(key("Enter")).toBe(true);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("codex", "swift");
  });
});
