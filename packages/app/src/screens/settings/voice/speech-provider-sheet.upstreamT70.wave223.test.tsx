/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SpeechSettingsPatch } from "@getpaseo/protocol/speech/rpc-schemas";

const { save, toastError, localModels } = vi.hoisted(() => ({
  save: vi.fn(async (_patch: SpeechSettingsPatch) => undefined),
  toastError: vi.fn(),
  localModels: {
    models: [
      {
        id: "model-1",
        kind: "stt" as const,
        label: "Local speech",
        description: "Offline model",
        languages: ["en", "fr"],
        downloadSizeBytes: 1024,
        isDefault: true,
        inUse: false,
        status: "not_installed",
      },
    ],
    isLoading: false,
    error: null,
    refresh: vi.fn(),
    download: vi.fn(),
    remove: vi.fn(),
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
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
  SettingsRow: ({
    children,
    label,
    error,
  }: {
    children?: React.ReactNode;
    label: string;
    error?: string | null;
  }) => (
    <div>
      <span>{label}</span>
      {children}
      {error ? <span data-testid="settings-row-error">{error}</span> : null}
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

describe("speech provider sheet wave223", () => {
  it("shows an unavailable local model, reports download failure, and retries successfully", async () => {
    const onClose = vi.fn();
    localModels.download.mockRejectedValueOnce(new Error("download failed"));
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
    const download = screen.getByTestId("voice-model-download-model-1");
    fireEvent.click(download);
    await act(async () => await Promise.resolve());
    expect(screen.getByTestId("settings-row-error").textContent).toBe("download failed");
    localModels.download.mockResolvedValueOnce(undefined);
    fireEvent.click(download);
    await act(async () => await Promise.resolve());
    expect(localModels.download).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("settings-row-error")).toBeNull();
  });

  it("exposes the non-STT OpenAI fields and saves after switching provider", async () => {
    const onClose = vi.fn();
    const ttsSnapshot = {
      siteId: "voiceMode.tts" as const,
      site: {
        provider: "openai" as const,
        hasApiKey: true,
        baseUrl: "https://api.example.test/v1",
        model: "gpt-4o-mini",
        voice: "alloy",
      },
      envOverrides: {},
    };
    render(
      <SpeechProviderSheet
        {...ttsSnapshot}
        title="Voice"
        localModels={localModels}
        visible
        onClose={onClose}
        onDismiss={vi.fn()}
        save={save}
      />,
    );
    expect(screen.getByText("settings.voice.openai.apiKey")).not.toBeNull();
    const selects = screen.getAllByRole("combobox");
    expect(selects.length).toBeGreaterThanOrEqual(3);
    fireEvent.change(selects[0]!, { target: { value: "local" } });
    fireEvent.click(screen.getByTestId("voice-provider-save"));
    await act(async () => await Promise.resolve());
    expect(save).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });
});
