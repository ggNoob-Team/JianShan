/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SpeechSettingsPatch } from "@getpaseo/protocol/speech/rpc-schemas";

const { save, toastError, localModels } = vi.hoisted(() => ({
  save: vi.fn(async (_patch: SpeechSettingsPatch) => undefined),
  toastError: vi.fn(),
  localModels: {
    models: [],
    isLoading: false,
    error: null,
    refresh: vi.fn(),
    download: vi.fn(),
    remove: vi.fn(),
  },
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/contexts/toast-api-context", () => ({
  useToast: () => ({ error: toastError, show: vi.fn() }),
}));
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    Platform: {
      ...actual.Platform,
      OS: "web",
      select: <T,>(options: { web?: T; default?: T }) => options.web ?? options.default,
    },
    Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
    View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  };
});
vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: (theme: Record<string, unknown>) => unknown) =>
      factory({
        colors: { foreground: "#111", foregroundMuted: "#777", destructive: "#b00" },
        spacing: { 1: 4, 1.5: 6, 2: 8, 3: 12, 4: 16 },
        fontSize: { sm: 12, base: 14 },
        fontWeight: { normal: "400" },
        borderRadius: { md: 8, lg: 12 },
      }),
  },
  withUnistyles: (Component: React.ComponentType<Record<string, unknown>>) => Component,
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    visible,
    children,
    footer,
    testID,
  }: {
    visible: boolean;
    children?: React.ReactNode;
    footer?: React.ReactNode;
    testID?: string;
  }) =>
    visible ? (
      <div data-testid={testID}>
        {children}
        {footer}
      </div>
    ) : null,
}));
const { SettingsInputMock, SettingsSelectMock } = vi.hoisted(() => ({
  SettingsInputMock: ({
    label,
    initialValue,
    onChangeText,
    testID,
  }: {
    label: string;
    initialValue: string;
    onChangeText: (value: string) => void;
    testID?: string;
  }) => {
    const handleChange = React.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => onChangeText(event.currentTarget.value),
      [onChangeText],
    );
    return (
      <label>
        {label}
        <input data-testid={testID} defaultValue={initialValue} onChange={handleChange} />
      </label>
    );
  },
  SettingsSelectMock: ({
    label,
    options,
    onValueChange,
    testID,
  }: {
    label: string;
    options: Array<{ value: string }>;
    onValueChange: (value: string) => void;
    testID?: string;
  }) => {
    const handleChange = React.useCallback(
      (event: React.ChangeEvent<HTMLSelectElement>) => onValueChange(event.currentTarget.value),
      [onValueChange],
    );
    return (
      <label>
        {label}
        <select data-testid={testID} onChange={handleChange}>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.value}
            </option>
          ))}
        </select>
      </label>
    );
  },
}));
vi.mock("@/components/settings", () => ({
  SettingsCard: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  SettingsRow: ({ children, label }: { children?: React.ReactNode; label: string }) => (
    <div>
      <span>{label}</span>
      {children}
    </div>
  ),
  SettingsInput: SettingsInputMock,
  SettingsSelect: SettingsSelectMock,
  SettingsInfoTip: () => null,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    testID,
  }: {
    children?: React.ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/segmented-control", () => ({
  SegmentedControl: ({
    options,
    onValueChange,
    testID,
  }: {
    options: Array<{ value: string }>;
    onValueChange: (value: string) => void;
    testID?: string;
  }) => {
    const handleChange = React.useCallback(
      (event: React.ChangeEvent<HTMLSelectElement>) => onValueChange(event.currentTarget.value),
      [onValueChange],
    );
    return (
      <select data-testid={testID} onChange={handleChange}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.value}
          </option>
        ))}
      </select>
    );
  },
}));
vi.mock("@/components/ui/press-highlight", () => ({
  PressHighlight: ({
    children,
    onPress,
    accessibilityLabel,
  }: {
    children?: React.ReactNode;
    onPress?: () => void;
    accessibilityLabel?: string;
  }) => (
    <button type="button" aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="spinner" />,
}));
vi.mock("@/workspace-labels/swatch", () => ({ WorkspaceLabelSwatchRow: () => null }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: vi.fn(async () => true) }));
vi.mock("lucide-react-native/icons/check", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/download", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/languages", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/trash", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/user-round", () => ({ default: () => null }));

import { SpeechProviderSheet } from "./speech-provider-sheet";

const snapshot = {
  siteId: "dictation.stt" as const,
  site: { provider: "local" as const, language: "en" },
  envOverrides: {},
};

afterEach(() => {
  cleanup();
  save.mockReset();
  save.mockResolvedValue(undefined);
  toastError.mockClear();
});

describe("speech provider sheet wave202", () => {
  it("shows local provider controls and saves a changed language", async () => {
    const onClose = vi.fn();
    render(
      <SpeechProviderSheet
        {...snapshot}
        title="Speech"
        localModels={localModels}
        visible
        onClose={onClose}
        onDismiss={vi.fn()}
        save={save}
      />,
    );
    expect(screen.getByTestId("voice-provider-sheet")).not.toBeNull();
    expect(screen.getByTestId("voice-provider-picker")).not.toBeNull();
    const language = screen.getByDisplayValue("en");
    fireEvent.change(language, { target: { value: "fr" } });
    fireEvent.click(screen.getByTestId("voice-provider-save"));
    await act(async () => await Promise.resolve());
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0]?.[0]).toMatchObject({
      dictation: { stt: { provider: "local", language: "fr" } },
    });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("keeps the sheet open and reports a failed save for retry", async () => {
    const onClose = vi.fn();
    save.mockRejectedValueOnce(new Error("settings unavailable"));
    render(
      <SpeechProviderSheet
        {...snapshot}
        title="Speech"
        localModels={localModels}
        visible
        onClose={onClose}
        onDismiss={vi.fn()}
        save={save}
      />,
    );
    fireEvent.change(screen.getByDisplayValue("en"), { target: { value: "de" } });
    fireEvent.click(screen.getByTestId("voice-provider-save"));
    await act(async () => await Promise.resolve());
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("settings.voice.saveError"));
    expect(onClose).not.toHaveBeenCalled();
    save.mockResolvedValueOnce(undefined);
    fireEvent.click(screen.getByTestId("voice-provider-save"));
    await act(async () => await Promise.resolve());
    expect(save).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenCalledOnce();
  });
});
