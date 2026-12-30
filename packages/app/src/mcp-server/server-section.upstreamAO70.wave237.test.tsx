/** @vitest-environment jsdom */

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonPermission } from "@getpaseo/protocol/messages";
import type { McpServerClient, McpServerConfigPatch, McpServerModel } from "./model";
import { createMcpServerModel } from "./model";
import { ServerSection } from "./server-section";
import { fakeStatus } from "./test-fixtures";

const mocks = vi.hoisted(() => ({
  t: (key: string, values?: Record<string, string | number>) => {
    const text: Record<string, string> = {
      "mcpServer.server.section": "Server",
      "mcpServer.server.enable": "Enable MCP Server",
      "mcpServer.server.enableHint": "Allow MCP clients to connect.",
      "mcpServer.server.statusListening": "Listening",
      "mcpServer.server.statusStopped": "Stopped",
      "mcpServer.server.saveFailed": `Save failed: ${String(values?.message)}`,
    };
    return text[key] ?? key;
  },
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: mocks.t }) }));
vi.mock("react-native", () => ({
  View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: (theme: { spacing: Record<number, number> }) => object) =>
      factory({ spacing: new Proxy({}, { get: () => 0 }) }),
  },
}));
vi.mock("@/components/settings", () => ({
  SettingsCard: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  SettingsSection: ({ children, title }: { children?: React.ReactNode; title: string }) => (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  ),
  SettingsSwitch: function MockSettingsSwitch({
    disabled,
    error,
    label,
    labelAccessory,
    value,
    onValueChange,
    testID,
  }: {
    disabled?: boolean;
    error?: string;
    label: string;
    labelAccessory?: React.ReactNode;
    value: boolean | null;
    onValueChange?: (value: boolean) => void;
    testID?: string;
  }) {
    const handleClick = React.useCallback(() => {
      if (value !== null) onValueChange?.(!value);
    }, [onValueChange, value]);
    return (
      <div>
        <span>
          {label}
          {labelAccessory}
        </span>
        {error ? <div role="alert">{error}</div> : null}
        <button
          type="button"
          role="switch"
          data-testid={testID}
          aria-checked={value === true}
          disabled={disabled}
          onClick={handleClick}
        >
          {value ? "On" : "Off"}
        </button>
      </div>
    );
  },
  SettingsAction: () => null,
  SettingsAddRow: () => null,
  SettingsRow: () => null,
  SettingsRowMenu: () => null,
}));
vi.mock("@/components/ui/status-badge", () => ({
  StatusBadge: ({ label, testID }: { label: string; testID?: string }) => (
    <span data-testid={testID}>{label}</span>
  ),
}));
vi.mock("@/components/ui/alert", () => ({ Alert: () => null }));
vi.mock("@/components/ui/button", () => ({ Button: () => null }));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: () => null,
  DropdownMenuContent: () => null,
  DropdownMenuItem: () => null,
}));
vi.mock("@/components/ui/dropdown-trigger", () => ({ DropdownTrigger: () => null }));
vi.mock("@/components/ui/form-field", () => ({ Field: () => null, FormTextInput: () => null }));
vi.mock("@/components/adaptive-modal-sheet", () => ({ AdaptiveModalSheet: () => null }));
vi.mock("@/data/query", () => ({
  useFetchQuery: () => ({ data: undefined, error: null, isPending: false }),
}));
vi.mock("@/tunnels/provider-picker", () => ({ TunnelProviderMenuItems: () => null }));
vi.mock("./parts", () => ({ useCopy: () => vi.fn() }));

function createModel(configureMcpServer: McpServerClient["configureMcpServer"]): {
  model: McpServerModel;
  stop: () => void;
} {
  const observation = () => ({ subscribe: () => () => {}, release: async () => {} });
  const client: McpServerClient = {
    getLastServerInfoMessage: () => ({ features: { mcpServer: true, mcpServerOAuth: true } }),
    observeMcpServerStatus: observation,
    observeMcpServerAccess: observation,
    configureMcpServer,
    listTunnelProviders: async () => ({ providers: [] }),
    createMcpServerToken: async (input: { label: string; permissions: DaemonPermission[] }) => ({
      credential: {
        id: "synthetic-credential",
        label: input.label,
        permissions: input.permissions,
        createdAt: "2026-01-01T00:00:00.000Z",
        lastUsedAt: null,
        expiresAt: null,
        authKind: "token",
        redirectHost: null,
      },
      token: "synthetic-token",
    }),
    revokeMcpServerCredential: async () => true,
    decideMcpServerApproval: async () => {},
    createMcpServerApprovalCode: async () => ({
      code: "synthetic-code",
      expiresAt: "2026-01-01T00:00:00.000Z",
    }),
  };
  const model = createMcpServerModel({ getClient: () => client, subscribe: () => () => {} });
  const stop = model.subscribe(() => {});
  return { model, stop };
}

function mount(model: McpServerModel, status = fakeStatus()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ServerSection model={model} status={status} />
    </QueryClientProvider>,
  );
}

beforeEach(() => undefined);
afterEach(() => cleanup());

describe("ServerSection upstream AO70 Wave237", () => {
  it("renders visible listening configuration and lets the user cancel by turning it off", async () => {
    const configure = vi.fn(async (_patch: McpServerConfigPatch) => fakeStatus({ enabled: false }));
    const { model, stop } = createModel(configure);
    mount(model, fakeStatus({ enabled: true }));

    expect(screen.getByTestId("mcp-server-status").textContent).toBe("Listening");
    const toggle = screen.getByTestId("mcp-server-enabled");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    await waitFor(() => expect(configure).toHaveBeenCalledWith({ enabled: false }));
    expect(toggle.hasAttribute("disabled")).toBe(false);
    stop();
  });

  it("keeps a failed configuration visible and recovers on retry", async () => {
    const configure = vi
      .fn<McpServerClient["configureMcpServer"]>()
      .mockRejectedValueOnce(new Error("Synthetic MCP save failure"))
      .mockResolvedValueOnce(fakeStatus({ enabled: false }));
    const { model, stop } = createModel(configure);
    mount(model, fakeStatus({ enabled: true }));

    fireEvent.click(screen.getByTestId("mcp-server-enabled"));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe("Save failed: Synthetic MCP save failure"),
    );
    expect(screen.getByTestId("mcp-server-enabled").hasAttribute("disabled")).toBe(false);

    fireEvent.click(screen.getByTestId("mcp-server-enabled"));
    await waitFor(() => expect(configure).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    stop();
  });

  it("disables the switch while a configuration request is pending", async () => {
    let resolveConfigure!: (status: ReturnType<typeof fakeStatus>) => void;
    const configure = vi.fn<McpServerClient["configureMcpServer"]>(
      () =>
        new Promise((resolve) => {
          resolveConfigure = resolve;
        }),
    );
    const { model, stop } = createModel(configure);
    mount(model, fakeStatus({ enabled: true }));

    fireEvent.click(screen.getByTestId("mcp-server-enabled"));
    await waitFor(() => expect(configure).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("mcp-server-enabled").getAttribute("aria-checked")).toBe("false");

    await act(async () => {
      resolveConfigure(fakeStatus({ enabled: false }));
    });
    await waitFor(() =>
      expect(screen.getByTestId("mcp-server-enabled").hasAttribute("disabled")).toBe(false),
    );
    stop();
  });
});
