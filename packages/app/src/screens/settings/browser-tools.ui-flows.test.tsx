/** @vitest-environment jsdom */

import React, { useCallback, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const testState = vi.hoisted(() => ({
  connected: true,
  supportsToolsConfig: true,
  config: { tools: { enabled: false, groups: { browser: false } } },
  patchConfig: vi.fn(),
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeIsConnected: () => testState.connected }));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => testState.supportsToolsConfig }));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: testState.config, patchConfig: testState.patchConfig }),
}));
vi.mock("@/components/settings", () => ({
  SettingsCollapsibleRow: ({
    children,
    label,
    hint,
    testID,
    control,
  }: {
    children?: ReactNode;
    label: string;
    hint: string;
    testID?: string;
    control?: ReactNode;
  }) => (
    <section data-testid={testID}>
      <h2>{label}</h2>
      <p>{hint}</p>
      {control}
      {children}
    </section>
  ),
  SettingsRow: ({
    children,
    label,
    testID,
  }: {
    children?: ReactNode;
    label: string;
    testID?: string;
  }) => (
    <div data-testid={testID}>
      <span>{label}</span>
      {children}
    </div>
  ),
}));
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    disabled,
    accessibilityLabel,
    testID,
  }: {
    value: boolean;
    onValueChange?: (value: boolean) => void;
    disabled?: boolean;
    accessibilityLabel?: string;
    testID?: string;
  }) => (
    <button
      type="button"
      role="switch"
      aria-label={accessibilityLabel}
      aria-checked={value}
      aria-disabled={disabled}
      data-testid={testID}
      disabled={disabled}
      onClick={useCallback(() => onValueChange?.(!value), [onValueChange, value])}
    />
  ),
}));
vi.mock("react-native", () => ({
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-unistyles", () => ({ StyleSheet: { create: () => ({}) } }));

import { HostAgentToolsRow } from "./agent-tools-row";

describe("agent tools settings migration", () => {
  beforeEach(() => {
    testState.connected = true;
    testState.supportsToolsConfig = true;
    testState.config = { tools: { enabled: false, groups: { browser: false } } };
    testState.patchConfig.mockReset();
  });

  afterEach(() => cleanup());

  function renderRow() {
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    return render(
      <QueryClientProvider client={queryClient}>
        <HostAgentToolsRow serverId="host-1" />
      </QueryClientProvider>,
    );
  }

  it("hides the migrated tools row while the host is disconnected", () => {
    testState.connected = false;
    renderRow();
    expect(screen.queryByTestId("host-page-tools-row")).toBeNull();
  });

  it("patches the actual tools config and keeps the browser group control disabled until enabled", async () => {
    testState.patchConfig.mockResolvedValue({ tools: { enabled: true } });
    renderRow();
    const master = screen.getByTestId("host-page-tools-master-switch");
    expect(master.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("host-page-browser-tools-switch").getAttribute("aria-disabled")).toBe(
      "true",
    );
    fireEvent.click(master);
    await waitFor(() =>
      expect(testState.patchConfig).toHaveBeenCalledWith({ tools: { enabled: true } }),
    );
  });

  it("keeps a failed patch visible and retries the same actual update", async () => {
    testState.patchConfig.mockRejectedValueOnce(new Error("disk full"));
    renderRow();
    fireEvent.click(screen.getByTestId("host-page-tools-master-switch"));
    await waitFor(() => expect(screen.getByText("disk full")).not.toBeNull());
    testState.patchConfig.mockResolvedValue({ tools: { enabled: true } });
    fireEvent.click(screen.getByTestId("host-page-tools-master-switch"));
    await waitFor(() => expect(testState.patchConfig).toHaveBeenCalledTimes(2));
  });
});
