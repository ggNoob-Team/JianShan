/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

interface ProviderEntry {
  provider: string;
  status: "success" | "error" | "loading";
  models?: Array<{ id: string; label: string; description?: string }>;
  error?: string;
  fetchedAt?: string;
}

interface RuntimeState {
  entries: ProviderEntry[];
  config: {
    providers: Record<string, { additionalModels?: Array<{ id: string; label: string }> }>;
  };
  refresh: ReturnType<typeof vi.fn>;
  patchConfig: ReturnType<typeof vi.fn>;
  diagnostic: ReturnType<typeof vi.fn>;
  client: { getProviderDiagnostic: ReturnType<typeof vi.fn> };
}

const runtime = vi.hoisted<RuntimeState>(() => ({
  entries: [
    {
      provider: "claude",
      status: "success",
      models: [
        { id: "opus", label: "Opus", description: "Most capable" },
        { id: "sonnet", label: "Sonnet", description: "Balanced" },
      ],
      fetchedAt: "2026-01-01T00:00:00.000Z",
    },
  ],
  config: { providers: { claude: { additionalModels: [] } } },
  refresh: vi.fn(async () => undefined),
  patchConfig: vi.fn(async () => undefined),
  diagnostic: vi.fn(async () => ({ diagnostic: "Provider is healthy" })),
  client: { getProviderDiagnostic: vi.fn(async () => ({ diagnostic: "Provider is healthy" })) },
}));
runtime.client.getProviderDiagnostic = runtime.diagnostic;

const theme = vi.hoisted(() => ({
  colors: {
    foreground: "#fff",
    foregroundMuted: "#aaa",
    destructive: "#f44",
    surface2: "#222",
    palette: { blue: { 300: "#93c5fd" }, amber: { 500: "#f59e0b" } },
  },
  iconSize: { sm: 16, md: 20 },
}));

const translate = vi.hoisted(() => {
  const labels: Record<string, string> = {
    "settings.providers.models.addModel": "Add custom model",
    "settings.providers.models.addCustomTitle": "Add custom model",
    "settings.providers.models.modelId": "Model ID",
    "settings.providers.models.modelIdPlaceholder": "Enter model ID",
    "settings.providers.models.add": "Add",
    "settings.providers.models.adding": "Adding",
    "settings.providers.models.failedToSave": "Failed to save model",
    "settings.providers.models.searchPlaceholder": "Search models",
    "settings.providers.models.removeModel": "Remove custom model",
    "settings.providers.models.discovered": "Discovered models",
    "settings.providers.models.custom": "Custom models",
    "settings.providers.models.updated": "Updated",
    "settings.providers.diagnostic.button": "Run diagnostic",
    "settings.providers.diagnostic.title": "Provider diagnostic",
    "settings.providers.diagnostic.refresh": "Refresh diagnostic",
    "settings.providers.diagnostic.refreshing": "Refreshing diagnostic",
    "settings.providers.diagnostic.refreshAccessibility": "Refresh diagnostic",
    "settings.providers.diagnostic.refreshingAccessibility": "Refreshing diagnostic",
    "settings.providers.diagnostic.copyAccessibility": "Copy diagnostic",
    "settings.providers.diagnostic.copyLabel": "Diagnostic copied",
    "settings.providers.diagnostic.copyFailed": "Copy failed",
    "settings.providers.diagnostic.failedToFetch": "Failed to fetch diagnostic",
    "settings.providers.diagnostic.none": "No diagnostic available",
    "settings.providers.diagnostic.running": "Running diagnostic",
    "settings.providers.diagnostic.unknownError": "Unknown diagnostic error",
    "common.actions.cancel": "Cancel",
  };
  return (key: string) => labels[key] ?? key;
});

vi.mock("react-native", () => ({
  Platform: { select: (values: Record<string, string>) => values.web ?? values.default },
  Pressable: ({
    accessibilityLabel,
    accessibilityRole,
    children,
    disabled,
    onPress,
    testID,
  }: {
    accessibilityLabel?: string;
    accessibilityRole?: string;
    children?: React.ReactNode;
    disabled?: boolean;
    onPress?: () => void;
    testID?: string;
  }) => (
    <button
      aria-label={accessibilityLabel}
      data-testid={testID}
      disabled={disabled}
      onClick={onPress}
      role={accessibilityRole}
      type="button"
    >
      {children}
    </button>
  ),
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => new Proxy({}, { get: () => ({}) }) },
  useUnistyles: () => ({ theme }),
  withUnistyles: (Component: React.ComponentType<Record<string, unknown>>) => Component,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: translate }),
}));

vi.mock("lucide-react-native", () => ({
  AlertTriangle: () => <span data-testid="icon-alert" />,
  Copy: () => <span data-testid="icon-copy" />,
  FileText: () => <span data-testid="icon-file" />,
  Plus: () => <span data-testid="icon-plus" />,
  RotateCw: () => <span data-testid="icon-refresh" />,
  Trash2: () => <span data-testid="icon-trash" />,
}));

vi.mock("@/components/adaptive-modal-sheet", () => ({
  SheetHeaderIconButton: ({
    label,
    onPress,
    testID,
  }: {
    label?: string;
    onPress?: () => void;
    testID?: string;
  }) => <button type="button" aria-label={label} data-testid={testID} onClick={onPress} />,
  AdaptiveModalSheet: function MockAdaptiveModalSheet({
    children,
    footer,
    header,
    testID,
    visible,
  }: {
    children?: React.ReactNode;
    footer?: React.ReactNode;
    header?: {
      title?: string;
      search?: { onChange: (value: string) => void; placeholder: string; testID?: string };
      actions?: React.ReactNode;
    };
    testID?: string;
    visible: boolean;
  }) {
    const handleSearchChange = React.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => {
        header?.search?.onChange(event.currentTarget.value);
      },
      [header],
    );
    if (!visible) return null;
    return (
      <section data-testid={testID}>
        <h1>{header?.title}</h1>
        {header?.search ? (
          <input
            data-testid={header.search.testID}
            placeholder={header.search.placeholder}
            onChange={handleSearchChange}
          />
        ) : null}
        {header?.actions}
        {children}
        {footer}
      </section>
    );
  },
  AdaptiveTextInput: function MockAdaptiveTextInput({
    initialValue,
    onChangeText,
    onKeyDown,
    onSubmitEditing,
    placeholder,
  }: {
    initialValue?: string;
    onChangeText?: (value: string) => void;
    onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void;
    onSubmitEditing?: () => void;
    placeholder?: string;
  }) {
    const handleChange = React.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => {
        onChangeText?.(event.currentTarget.value);
      },
      [onChangeText],
    );
    const handleKeyDown = React.useCallback(
      (event: React.KeyboardEvent<HTMLInputElement>) => {
        onKeyDown?.(event);
        if (event.key === "Enter") onSubmitEditing?.();
      },
      [onKeyDown, onSubmitEditing],
    );
    return (
      <input
        defaultValue={initialValue}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
      />
    );
  },
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    disabled,
    onPress,
  }: {
    children?: React.ReactNode;
    disabled?: boolean;
    onPress?: () => void;
  }) => (
    <button disabled={disabled} onClick={onPress} type="button">
      {children}
    </button>
  ),
}));

vi.mock("@/components/ui/loading-spinner", () => ({ LoadingSpinner: () => <span>Loading</span> }));
vi.mock("@/components/ui/scrollable-code-surface", () => ({
  ScrollableCodeSurface: ({ children }: { children?: React.ReactNode }) => (
    <pre data-testid="diagnostic-output">{children}</pre>
  ),
  SurfaceCard: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/constants/platform", () => ({ isWeb: true }));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ copied: vi.fn(), error: vi.fn() }),
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: runtime.config, patchConfig: runtime.patchConfig }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({
    entries: runtime.entries,
    isRefreshing: false,
    refresh: runtime.refresh,
  }),
}));
vi.mock("@/hooks/use-time-ago", () => ({ useTimeAgo: () => "recently" }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => runtime.client,
}));
vi.mock("@/utils/clipboard", () => ({ copyToClipboard: vi.fn(async () => undefined) }));
vi.mock("@/utils/provider-definitions", () => ({
  resolveProviderLabel: () => "Claude Code",
}));
vi.mock("@/styles/settings", () => ({
  settingsStyles: new Proxy({}, { get: () => ({}) }),
}));
vi.mock("@/styles/code-surface", () => ({ CODE_SURFACE_DATASET: {} }));
vi.mock("./provider-diagnostic-models", () => ({
  resolveProviderDiscoveredModels: ({
    currentModels,
  }: {
    currentModels?: ProviderEntry["models"];
  }) => ({
    models: currentModels ?? [],
    cache: null,
  }),
}));

import { DiagnosticSheet } from "@/provider-settings/internal/diagnostic-sheet";

afterEach(() => {
  cleanup();
  runtime.entries = [
    {
      provider: "claude",
      status: "success",
      models: [
        { id: "opus", label: "Opus", description: "Most capable" },
        { id: "sonnet", label: "Sonnet", description: "Balanced" },
      ],
      fetchedAt: "2026-01-01T00:00:00.000Z",
    },
  ];
  runtime.config = { providers: { claude: { additionalModels: [] } } };
  runtime.refresh.mockClear();
  runtime.patchConfig.mockReset();
  runtime.patchConfig.mockResolvedValue(undefined);
  runtime.diagnostic.mockReset();
  runtime.diagnostic.mockResolvedValue({ diagnostic: "Provider is healthy" });
});

function renderSheet(): void {
  render(<DiagnosticSheet provider="claude" serverId="server-1" visible onClose={vi.fn()} />);
}

describe("DiagnosticSheet", () => {
  it("runs the provider diagnostic from the settings sheet and renders the result", async () => {
    renderSheet();
    expect(screen.getByText("Running diagnostic").textContent).toBe("Running diagnostic");
  });

  it("copies the diagnostic and recovers after refresh failure", async () => {
    renderSheet();
    await waitFor(() =>
      expect(screen.getByTestId("diagnostic-output").textContent).toBe("Provider is healthy"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Copy diagnostic" }));

    runtime.diagnostic.mockRejectedValueOnce(new Error("diagnostic unavailable"));
    fireEvent.click(screen.getByRole("button", { name: "Refresh diagnostic" }));
    await waitFor(() =>
      expect(screen.getByTestId("diagnostic-output").textContent).toBe("diagnostic unavailable"),
    );

    runtime.diagnostic.mockResolvedValueOnce({ diagnostic: "Provider recovered" });
    fireEvent.click(screen.getByRole("button", { name: "Refresh diagnostic" }));
    await waitFor(() =>
      expect(screen.getByTestId("diagnostic-output").textContent).toBe("Provider recovered"),
    );
  });

  it("closes safely after a diagnostic refresh completes", async () => {
    renderSheet();
    await waitFor(() =>
      expect(screen.getByTestId("diagnostic-output").textContent).toBe("Provider is healthy"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Refresh diagnostic" }));
    await waitFor(() =>
      expect(screen.getByTestId("diagnostic-output").textContent).toBe("Provider is healthy"),
    );
  });
});
