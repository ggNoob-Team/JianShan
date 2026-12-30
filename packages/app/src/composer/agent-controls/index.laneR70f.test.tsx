/** @vitest-environment jsdom */

import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentMode, AgentModelDefinition } from "@getpaseo/protocol/agent-types";
import type { ProviderSelectorProvider } from "@/provider-selection/provider-selection";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { ComposerKeyboardScopeProvider } from "@/composer/keyboard-scope";
import { ActionRegistryProvider, createActionRegistry, createActionScopeStore } from "@/actions";
import { KeybindingRegistryProvider, createKeybindingRegistry } from "@/keyboard";
import { DraftAgentControls, type DraftAgentControlsProps } from "./index";

vi.mock("@/command-center/agent-control-registration", () => ({
  useAgentControlCommandCenterActions: () => undefined,
}));

vi.mock("@/agent-profiles", () => ({
  useAgentProfilePicker: () => null,
  useAgentProfileEditor: () => ({
    openCreateFromModel: () => undefined,
    openEdit: () => undefined,
    element: null,
  }),
}));

vi.mock("@/contexts/toast-api-context", () => ({
  useToast: () => ({ show: () => undefined, copied: () => undefined, error: () => undefined }),
  ToastApiProvider: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock("@/composer/agent-controls/model-sheet", () => ({
  CompactModelSheet: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock("@/components/combined-model-selector", () => ({
  CombinedModelSelector: ({ children }: { children?: React.ReactNode }) => children,
}));

vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({ children, visible }: { children?: React.ReactNode; visible?: boolean }) =>
    visible ? children : null,
}));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => children,
  TooltipContent: () => null,
}));

vi.mock("@/components/ui/combobox-trigger", () => ({
  ComboboxTrigger: React.forwardRef<
    HTMLButtonElement,
    {
      children?: React.ReactNode;
      disabled?: boolean;
      onPress?: () => void;
      accessibilityLabel?: string;
      testID?: string;
    }
  >(({ children, disabled, onPress, accessibilityLabel, testID }, ref) => (
    <button
      ref={ref}
      type="button"
      disabled={disabled}
      aria-label={accessibilityLabel}
      data-testid={testID}
      onClick={onPress}
    >
      {children}
    </button>
  )),
}));

function MockComboboxOption({
  option,
  onSelect,
}: {
  option: { id: string; label: string };
  onSelect?: (id: string) => void;
}) {
  const handleClick = React.useCallback(() => onSelect?.(option.id), [onSelect, option.id]);
  return (
    <button type="button" onClick={handleClick}>
      {option.label}
    </button>
  );
}

vi.mock("@/components/ui/combobox", () => ({
  Combobox: ({
    options,
    open,
    onSelect,
  }: {
    options?: Array<{ id: string; label: string }>;
    open?: boolean;
    onSelect?: (id: string) => void;
  }) =>
    open ? (
      <div>
        {(options ?? []).map((option) => (
          <MockComboboxOption key={option.id} option={option} onSelect={onSelect} />
        ))}
      </div>
    ) : null,
  ComboboxItem: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button type="button" onClick={onPress}>
      {label}
    </button>
  ),
}));

function toastApi() {
  return { show: vi.fn(), copied: vi.fn(), error: vi.fn() };
}

const modes = [
  { id: "build", label: "Build" },
  { id: "plan", label: "Plan" },
] satisfies AgentMode[];

const models = [
  {
    provider: "codex",
    id: "gpt-5.4",
    label: "GPT-5.4",
    isDefault: true,
    thinkingOptions: [],
    defaultThinkingOptionId: "high",
  },
] satisfies AgentModelDefinition[];

const providers = [
  {
    id: "codex",
    label: "Codex",
    modelSelection: {
      kind: "models" as const,
      rows: [
        {
          favoriteKey: "codex:gpt-5.4",
          provider: "codex",
          providerLabel: "Codex",
          modelId: "gpt-5.4",
          modelLabel: "GPT-5.4",
          isDefault: true,
        },
      ],
    },
  },
] satisfies ProviderSelectorProvider[];

function renderControls(overrides: Partial<DraftAgentControlsProps> = {}) {
  const onSelectMode = vi.fn();
  const props: DraftAgentControlsProps = {
    providerDefinitions: [],
    selectedProvider: "codex",
    modeOptions: modes,
    selectedMode: "build",
    onSelectMode,
    models,
    selectedModel: "gpt-5.4",
    effectiveModelId: "gpt-5.4",
    onSelectModel: vi.fn(),
    isModelLoading: false,
    modelSelectorProviders: providers,
    isAllModelsLoading: false,
    onSelectProviderAndModel: vi.fn(),
    thinkingOptions: [],
    selectedThinkingOptionId: "",
    onSelectThinkingOption: vi.fn(),
    onApplyAgentProfile: vi.fn(),
    options: {},
    onSetOption: vi.fn(),
    context: "draft",
    metadata: {},
    onSetMetadata: vi.fn(),
    isCompactLayout: false,
    ...overrides,
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const scopes = createActionScopeStore();
  const actions = createActionRegistry({ scopes });
  const keybindings = createKeybindingRegistry({ actions, scopes });
  const view = render(
    <ActionRegistryProvider actions={actions} scopes={scopes}>
      <KeybindingRegistryProvider keybindings={keybindings}>
        <QueryClientProvider client={queryClient}>
          <ToastApiProvider api={toastApi()}>
            <ComposerKeyboardScopeProvider
              isPaneFocused={true}
              isActiveComposer={true}
              isCommandCenterTarget={false}
            >
              <DraftAgentControls {...props} draftId="draft-1" serverId="server-1" showToolbar />
            </ComposerKeyboardScopeProvider>
          </ToastApiProvider>
        </QueryClientProvider>
      </KeybindingRegistryProvider>
    </ActionRegistryProvider>,
  );
  return { view, onSelectMode };
}

afterEach(() => cleanup());

describe("draft agent controls public interactions", () => {
  it("opens the mode selector and applies the chosen mode", () => {
    const { view, onSelectMode } = renderControls();

    fireEvent.click(view.getByTestId("mode-control"));
    fireEvent.click(view.getByText("Plan"));

    expect(onSelectMode).toHaveBeenCalledExactlyOnceWith("plan");
  });

  it("keeps a disabled mode control from changing the draft selection", () => {
    const { view, onSelectMode } = renderControls({ disabled: true });

    fireEvent.click(view.getByTestId("mode-control"));

    expect(onSelectMode).not.toHaveBeenCalled();
    expect(view.queryByTestId("mode-search-input")).toBeNull();
  });
});
