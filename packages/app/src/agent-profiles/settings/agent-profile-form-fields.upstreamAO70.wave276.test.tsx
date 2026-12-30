/** @vitest-environment jsdom */

import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentProfileFormModel, AgentProfileFormState } from "../internal/profile-form-model";
import { AgentProfileFormFields } from "./agent-profile-form-fields";

interface MockColors {
  foreground: string;
  foregroundMuted: string;
  palette: { red: Record<number, string> };
}

interface MockTheme {
  colors: MockColors;
  fontSize: Record<string, number>;
  fontWeight: Record<string, string>;
  opacity: Record<number, number>;
  spacing: Record<number, number>;
}

const mocks = vi.hoisted(() => ({
  t: (key: string) => key,
  refresh: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: mocks.t }),
  initReactI18next: { type: "3rdParty", init: () => undefined },
}));
vi.mock("react-native", () => ({
  Text: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <span data-testid={testID}>{children}</span>
  ),
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: (theme: MockTheme) => object) =>
      factory({
        colors: {
          foreground: "#000",
          foregroundMuted: "#000",
          palette: { red: new Proxy({}, { get: () => "#000" }) },
        },
        fontSize: new Proxy({}, { get: () => 14 }),
        fontWeight: new Proxy({}, { get: () => "400" }),
        opacity: new Proxy({}, { get: () => 1 }),
        spacing: new Proxy({}, { get: () => 0 }),
      }),
  },
  withUnistyles: (component: React.ComponentType) => component,
}));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({
    entries: [],
    isLoading: false,
    isFetching: false,
    isRefreshing: false,
    refresh: mocks.refresh,
  }),
}));
vi.mock("@/components/combined-model-selector", () => ({
  CombinedModelSelector: ({
    renderTrigger,
  }: {
    renderTrigger: (props: {
      selectedModelLabel: string;
      disabled: boolean;
      isOpen: boolean;
      hovered: boolean;
      pressed: boolean;
      onPress: () => void;
    }) => React.ReactNode;
  }) => (
    <div data-testid="combined-model-selector">
      {renderTrigger({
        selectedModelLabel: "Choose model",
        disabled: false,
        isOpen: false,
        hovered: false,
        pressed: false,
        onPress: () => undefined,
      })}
    </div>
  ),
}));
vi.mock("@/provider-selection/provider-selection", () => ({
  buildSelectableProviderSelectorProviders: () => [],
}));
vi.mock("@/components/settings", () => ({
  SettingsCard: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  SettingsCollapsibleRow: ({
    children,
    label,
    testID,
  }: {
    children?: React.ReactNode;
    label: string;
    testID?: string;
  }) => (
    <div data-testid={testID}>
      <span>{label}</span>
      {children}
    </div>
  ),
  SettingsSelect: () => null,
  SettingsSwitch: function MockSettingsSwitch({
    disabled,
    onValueChange,
    testID,
    value,
  }: {
    disabled?: boolean;
    onValueChange?: (value: boolean) => void;
    testID?: string;
    value: boolean | null;
  }) {
    const handleClick = React.useCallback(() => {
      if (value !== null) onValueChange?.(!value);
    }, [onValueChange, value]);
    return (
      <button
        type="button"
        data-testid={testID}
        disabled={disabled}
        aria-checked={value === true}
        onClick={handleClick}
      />
    );
  },
}));
vi.mock("@/components/ui/form-field", () => ({
  Field: ({
    children,
    error,
    label,
    testID,
  }: {
    children?: React.ReactNode;
    error?: string | null;
    label?: string;
    testID?: string;
  }) => (
    <label data-testid={testID}>
      {label}
      {children}
      {error ? <span role="alert">{error}</span> : null}
    </label>
  ),
  FormTextInput: function MockInput({
    initialValue,
    onChangeText,
    testID,
    editable = true,
  }: {
    initialValue: string;
    onChangeText: (value: string) => void;
    testID?: string;
    editable?: boolean;
  }) {
    const [value, setValue] = React.useState(initialValue);
    const handleChange = React.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => {
        setValue(event.currentTarget.value);
        onChangeText(event.currentTarget.value);
      },
      [onChangeText],
    );
    return (
      <input data-testid={testID} value={value} disabled={!editable} onChange={handleChange} />
    );
  },
}));
vi.mock("@/components/ui/select-field", () => ({
  SelectField: ({
    disabled,
    label,
    testID,
    triggerTestID,
  }: {
    disabled?: boolean;
    label: string;
    testID?: string;
    triggerTestID?: string;
  }) => (
    <div data-testid={testID}>
      <button type="button" data-testid={triggerTestID} disabled={disabled}>
        {label}
      </button>
    </div>
  ),
  SelectFieldTrigger: ({ label, testID }: { label: string; testID?: string }) => (
    <button type="button" data-testid={testID}>
      {label}
    </button>
  ),
}));
vi.mock("@/components/ui/segmented-control", () => ({
  SegmentedControl: function MockSegmentedControl({
    options,
    onValueChange,
    testID,
  }: {
    options: Array<{ label: string; value: string }>;
    onValueChange: (value: string) => void;
    testID?: string;
  }) {
    return (
      <div data-testid={testID}>
        {options.map((option) => (
          <SegmentButton key={option.value} option={option} onValueChange={onValueChange} />
        ))}
      </div>
    );
  },
}));
function SegmentButton({
  option,
  onValueChange,
}: {
  option: { label: string; value: string };
  onValueChange: (value: string) => void;
}) {
  const handleClick = React.useCallback(
    () => onValueChange(option.value),
    [onValueChange, option.value],
  );
  return (
    <button type="button" onClick={handleClick}>
      {option.label}
    </button>
  );
}
vi.mock("@/components/ui/loading-spinner", () => ({ LoadingSpinner: () => <span>Loading</span> }));
vi.mock("@/components/ui/icon-color", () => ({ mutedIconColorMapping: {} }));
vi.mock("@/styles/theme", () => ({ ICON_SIZE: { sm: 14 } }));
vi.mock("./agent-profile-appearance-field", () => ({ AgentProfileIconButton: () => null }));
vi.mock("../internal/agent-profile-glyph", () => ({ AgentProfileGlyph: () => null }));

const STATE: AgentProfileFormState = {
  mode: "edit",
  name: "Synthetic profile",
  icon: "bot",
  color: "blue",
  systemPrompt: "Synthetic prompt",
  notes: "Synthetic notes",
  provider: "synthetic-provider",
  modelId: "synthetic-model",
  modeId: "",
  thinkingOptionId: "",
  options: {},
  optionEdits: {},
  providerOptions: [],
  unifiedModelOptions: [],
  modelOptions: [],
  modeOptions: [],
  thinkingOptions: [],
  controls: [],
  controlOptions: {},
  drawnControlKeys: new Set(),
  answeredControlKeys: new Set(),
  providerDisplay: { label: "Synthetic provider" },
  modelDisplay: { label: "Synthetic model" },
  modeDisplay: null,
  thinkingDisplay: null,
  catalogResolution: "complete",
  controlsResolution: "complete",
  controlsPending: false,
  controlsRequest: null,
  controlsRequestKey: null,
  disclosure: {
    showModelField: true,
    showModeField: false,
    showThinkingField: false,
    showControlsField: false,
  },
  isDirty: false,
  draftRevision: 0,
  isSubmitting: false,
  submitError: null,
  canSubmit: true,
  submitValue: null,
};

const SUBMITTING_STATE: AgentProfileFormState = {
  ...STATE,
  isSubmitting: true,
  submitError: "Synthetic validation failure",
};

function model(): AgentProfileFormModel {
  return {
    getState: () => STATE,
    subscribe: () => () => undefined,
    close: vi.fn(),
    applyProviderCatalog: vi.fn(),
    applyControls: vi.fn(),
    applyControlsUnavailable: vi.fn(),
    setName: vi.fn(),
    setAppearance: vi.fn(),
    setSystemPrompt: vi.fn(),
    setNotes: vi.fn(),
    setProvider: vi.fn(),
    setProviderModel: vi.fn(),
    setModel: vi.fn(),
    setMode: vi.fn(),
    setThinking: vi.fn(),
    setOption: vi.fn(),
    setSubmitting: vi.fn(),
    setSubmitError: vi.fn(),
  };
}

beforeEach(() => mocks.refresh.mockReset());
afterEach(() => cleanup());

describe("AgentProfileFormFields upstream AO70 Wave276", () => {
  it("renders visible defaults and forwards typed name/prompt/notes edits", () => {
    const form = model();
    render(<AgentProfileFormFields serverId="synthetic-server" model={form} state={STATE} />);
    expect(screen.getByTestId("agent-profile-model-trigger").textContent).toBe("Synthetic model");
    const nameInput = screen.getByTestId("agent-profile-name-input");
    expect(nameInput).toBeInstanceOf(HTMLInputElement);
    if (!(nameInput instanceof HTMLInputElement)) throw new Error("Expected a name input");
    expect(nameInput.value).toBe("Synthetic profile");
    fireEvent.change(screen.getByTestId("agent-profile-name-input"), {
      target: { value: "Changed name" },
    });
    fireEvent.change(screen.getByTestId("agent-profile-system-prompt-input"), {
      target: { value: "Changed prompt" },
    });
    fireEvent.change(screen.getByTestId("agent-profile-notes-input"), {
      target: { value: "Changed notes" },
    });
    expect(form.setName).toHaveBeenCalledWith("Changed name");
    expect(form.setSystemPrompt).toHaveBeenCalledWith("Changed prompt");
    expect(form.setNotes).toHaveBeenCalledWith("Changed notes");
  });

  it("shows exact submit error and disables fields while submitting", () => {
    const form = model();
    render(
      <AgentProfileFormFields serverId="synthetic-server" model={form} state={SUBMITTING_STATE} />,
    );
    expect(screen.getByTestId("agent-profile-submit-error").textContent).toBe(
      "Synthetic validation failure",
    );
    expect(screen.getByTestId("agent-profile-name-input").hasAttribute("disabled")).toBe(true);
  });
});
