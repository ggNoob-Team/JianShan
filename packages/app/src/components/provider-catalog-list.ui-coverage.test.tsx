/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACP_PROVIDER_CATALOG } from "@/data/acp-provider-catalog";
import { AddProviderSheet } from "@/provider-settings/internal/add-provider-sheet";

const runtime = vi.hoisted(() => ({
  catalog: [] as typeof ACP_PROVIDER_CATALOG,
  providers: [] as Array<{ provider: string }>,
  addingProviderId: null as string | null,
  add: vi.fn(async () => true),
}));

const translate = vi.hoisted(() => {
  const values: Record<string, string> = {
    "settings.providers.addProvider": "Add provider",
    "providerCatalog.search": "Search providers",
    "providerCatalog.noProviders": "No providers found",
    "providerCatalog.actions.addProvider": "Add provider",
    "providerCatalog.actions.add": "Add",
    "providerCatalog.actions.adding": "Adding",
  };
  return (key: string, valuesArg?: { provider?: string }) =>
    valuesArg?.provider ? `${values[key] ?? key} ${valuesArg.provider}` : (values[key] ?? key);
});

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: translate }) }));
vi.mock("react-native", () => ({
  ActivityIndicator: () => <span data-testid="loading" />,
  Platform: {
    OS: "web",
    select: <T,>(values: { web?: T; default?: T }) => values.web ?? values.default,
  },
  Pressable: ({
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
    <button data-testid={testID} disabled={disabled} onClick={onPress} type="button">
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
  withUnistyles: (Component: React.ComponentType<Record<string, unknown>>) => Component,
  useUnistyles: () => ({
    theme: { colors: { foreground: "#fff", foregroundMuted: "#aaa" }, iconSize: { md: 16 } },
  }),
}));
vi.mock("react-native-svg", () => ({ SvgXml: () => <span data-testid="provider-icon" /> }));
vi.mock("lucide-react-native/icons/package-plus", () => ({
  default: () => <span data-testid="provider-icon" />,
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: function MockAdaptiveModalSheet({
    children,
    header,
    testID,
    visible,
  }: {
    children?: React.ReactNode;
    header?: {
      title?: string;
      search?: { onChange: (value: string) => void; placeholder?: string; testID?: string };
    };
    testID?: string;
    visible: boolean;
  }) {
    const handleSearchChange = React.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) =>
        header?.search?.onChange(event.currentTarget.value),
      [header],
    );
    return visible ? (
      <section data-testid={testID}>
        <h1>{header?.title}</h1>
        {header?.search ? (
          <input
            data-testid={header.search.testID}
            placeholder={header.search.placeholder}
            onChange={handleSearchChange}
          />
        ) : null}
        {children}
      </section>
    ) : null;
  },
}));
vi.mock("@/components/settings", () => ({
  SettingsCard: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  SettingsRow: ({
    children,
    label,
    testID,
    hint,
  }: {
    children?: React.ReactNode;
    label?: string;
    testID?: string;
    hint?: string;
  }) => (
    <div data-testid={testID}>
      <span>{label}</span>
      <span>{hint}</span>
      {children}
    </div>
  ),
}));
vi.mock("@/hooks/use-acp-provider-catalog", () => ({
  useAcpProviderCatalog: () => ({ entries: runtime.catalog }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: runtime.providers }),
}));
vi.mock("@/provider-settings/internal/provider-config", () => ({
  useProviderConfigActions: () => ({
    add: runtime.add,
    addingProviderId: runtime.addingProviderId,
  }),
}));

function entry(id: string) {
  const found = ACP_PROVIDER_CATALOG.find((item) => item.id === id);
  if (!found) throw new Error(`Missing catalog entry ${id}`);
  return found;
}

afterEach(() => {
  cleanup();
  runtime.catalog = [];
  runtime.providers = [];
  runtime.addingProviderId = null;
  runtime.add.mockClear();
});

describe("AddProviderSheet migrated catalog interaction", () => {
  it("mounts, filters, clears, and installs the selected provider", () => {
    const amp = entry("amp-acp");
    const gemini = entry("gemini");
    runtime.catalog = [amp, gemini];
    const onAdded = vi.fn();
    const { rerender } = render(
      <AddProviderSheet serverId="server-1" visible onClose={vi.fn()} onAdded={onAdded} />,
    );

    expect(screen.getByTestId("add-provider-sheet")).not.toBeNull();
    expect(screen.getByText(amp.title)).not.toBeNull();
    expect(screen.getByText(gemini.title)).not.toBeNull();

    fireEvent.change(screen.getByTestId("provider-catalog-search"), {
      target: { value: amp.title },
    });
    expect(screen.getByText(amp.title)).not.toBeNull();
    expect(screen.queryByText(gemini.title)).toBeNull();

    fireEvent.change(screen.getByTestId("provider-catalog-search"), { target: { value: "" } });
    expect(screen.getByText(gemini.title)).not.toBeNull();

    fireEvent.click(screen.getByTestId(`install-provider-${amp.id}`));
    expect(runtime.add).toHaveBeenCalledWith(amp);

    runtime.providers = [{ provider: amp.id }];
    rerender(<AddProviderSheet serverId="server-1" visible onClose={vi.fn()} onAdded={onAdded} />);
    expect(screen.queryByText(amp.title)).toBeNull();
    expect(screen.getByText(gemini.title)).not.toBeNull();
  });

  it("shows the pending add state and an empty catalog state", () => {
    const amp = entry("amp-acp");
    runtime.catalog = [amp];
    runtime.addingProviderId = amp.id;
    const { rerender } = render(
      <AddProviderSheet serverId="server-1" visible onClose={vi.fn()} onAdded={vi.fn()} />,
    );

    const add = screen.getByTestId(`install-provider-${amp.id}`);
    expect(add.hasAttribute("disabled")).toBe(true);
    expect(add.textContent).toBe("Adding");

    runtime.catalog = [];
    runtime.addingProviderId = null;
    rerender(<AddProviderSheet serverId="server-1" visible onClose={vi.fn()} onAdded={vi.fn()} />);
    expect(screen.getByText("No providers found")).not.toBeNull();
  });
});
