/** @vitest-environment jsdom */

import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultHostAppearance } from "@/hosts/appearance";
import type { HostProfile } from "@/types/host-connection";

interface MockTheme {
  borderRadius: Record<string, number>;
  colors: Record<string, string>;
  spacing: Record<number, number>;
}

const mocks = vi.hoisted(() => ({
  connected: true,
  configLoading: false,
  localServerId: "synthetic-local" as string | null,
  relayEnabled: false,
  patchConfig: vi.fn(async () => ({ relay: { enabled: true } })),
  setAccess: vi.fn(async () => undefined),
  setSameUser: vi.fn(async () => undefined),
  t: (key: string) => key,
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: mocks.t }) }));
vi.mock("@/hooks/use-is-local-daemon", () => ({
  useLocalDaemonServerId: () => mocks.localServerId,
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({
    config: { relay: { enabled: mocks.relayEnabled } },
    isLoading: mocks.configLoading,
    patchConfig: mocks.patchConfig,
  }),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeIsConnected: () => mocks.connected,
  useHostRuntimeClient: () => ({
    getLastServerInfoMessage: () => ({ features: { relayConfig: true } }),
  }),
  useHostMutations: () => ({
    setRemoteLocalHostAccess: mocks.setAccess,
    setRemoteLocalHostSameUserOnly: mocks.setSameUser,
  }),
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: (theme: MockTheme) => object) =>
      factory({
        borderRadius: new Proxy({}, { get: () => 0 }),
        colors: new Proxy({}, { get: () => "#000" }),
        spacing: new Proxy({}, { get: () => 0 }),
      }),
  },
}));
vi.mock("react-native", () => ({
  View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/settings", () => ({
  SettingsCard: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  SettingsRow: ({
    children,
    error,
    hint,
    label,
  }: {
    children?: React.ReactNode;
    error?: string;
    hint?: string;
    label?: string;
  }) => (
    <div>
      <span>{label}</span>
      <span>{hint}</span>
      {error ? <span role="alert">{error}</span> : null}
      {children}
    </div>
  ),
  SettingsSection: ({ children, title }: { children?: React.ReactNode; title: string }) => (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  ),
}));
vi.mock("@/components/ui/switch", () => ({
  Switch: function MockSwitch({
    disabled,
    onValueChange,
    testID,
    value,
  }: {
    disabled?: boolean;
    onValueChange: (value: boolean) => void;
    testID?: string;
    value: boolean;
  }) {
    const handleClick = React.useCallback(() => onValueChange(!value), [onValueChange, value]);
    return (
      <button
        type="button"
        role="switch"
        aria-checked={value}
        disabled={disabled}
        data-testid={testID}
        onClick={handleClick}
      />
    );
  },
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({ children, visible }: { children?: React.ReactNode; visible: boolean }) =>
    visible ? <div role="dialog">{children}</div> : null,
}));
vi.mock("@/components/relay-consent-prompt", () => ({
  RelayConsentPrompt: function MockRelayConsentPrompt({
    cancelLabel,
    enableLabel,
    enablingLabel,
    error,
    onCancel,
    onEnable,
    pending,
    retryLabel,
  }: {
    cancelLabel: string;
    enableLabel: string;
    enablingLabel: string;
    error: string | null;
    onCancel: () => void;
    onEnable: () => void;
    pending: boolean;
    retryLabel: string;
  }) {
    let actionLabel = enableLabel;
    if (error) actionLabel = retryLabel;
    if (pending) actionLabel = enablingLabel;
    return (
      <div data-testid="relay-consent-prompt">
        {error ? <div role="alert">{error}</div> : null}
        <button type="button" onClick={onEnable} disabled={pending}>
          {actionLabel}
        </button>
        <button type="button" onClick={onCancel} disabled={pending}>
          {cancelLabel}
        </button>
      </div>
    );
  },
}));

import { RemoteLocalHostAccessCard } from "./remote-local-host-access-card";

const HOST: HostProfile = {
  serverId: "synthetic-remote",
  clientName: "Synthetic client",
  label: "Synthetic remote",
  appearance: defaultHostAppearance(),
  lifecycle: {},
  remoteLocalHost: { enabled: false, localServerId: "synthetic-local" },
  connections: [
    { id: "synthetic-connection", type: "directTcp", endpoint: "synthetic.example:6767" },
  ],
  preferredConnectionId: "synthetic-connection",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

beforeEach(() => {
  mocks.connected = true;
  mocks.configLoading = false;
  mocks.localServerId = "synthetic-local";
  mocks.relayEnabled = false;
  mocks.patchConfig.mockReset();
  mocks.patchConfig.mockResolvedValue({ relay: { enabled: true } });
  mocks.setAccess.mockReset();
  mocks.setAccess.mockResolvedValue(undefined);
  mocks.setSameUser.mockReset();
  mocks.setSameUser.mockResolvedValue(undefined);
});

afterEach(() => cleanup());

describe("RemoteLocalHostAccessCard upstream AO70", () => {
  it("shows the access controls as unavailable while either host is offline", () => {
    mocks.connected = false;
    render(<RemoteLocalHostAccessCard host={HOST} />);

    expect(screen.getByTestId("host-page-remote-local-host-switch").hasAttribute("disabled")).toBe(
      true,
    );
    expect(
      screen.getByTestId("host-page-remote-local-host-same-user-switch").hasAttribute("disabled"),
    ).toBe(false);
    expect(screen.getByTestId("host-page-remote-local-host-card").textContent).toContain(
      "settings.host.remoteLocalHost.offline",
    );
  });

  it("keeps the access error visible and retries a failed access change", async () => {
    mocks.relayEnabled = true;
    mocks.setAccess.mockRejectedValueOnce(new Error("Synthetic access failure"));
    render(<RemoteLocalHostAccessCard host={HOST} />);

    fireEvent.click(screen.getByTestId("host-page-remote-local-host-switch"));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe("Synthetic access failure"),
    );

    fireEvent.click(screen.getByTestId("host-page-remote-local-host-switch"));
    await waitFor(() => expect(mocks.setAccess).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows relay enable failure and lets the owner retry before granting access", async () => {
    mocks.patchConfig.mockRejectedValueOnce(new Error("Synthetic relay failure"));
    render(<RemoteLocalHostAccessCard host={HOST} />);

    fireEvent.click(screen.getByTestId("host-page-remote-local-host-switch"));
    fireEvent.click(screen.getByRole("button", { name: "pairing.device.enableRelay" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe("Synthetic relay failure"),
    );

    fireEvent.click(screen.getByRole("button", { name: "pairing.device.retry" }));
    await waitFor(() => expect(mocks.patchConfig).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(mocks.setAccess).toHaveBeenCalledWith(HOST.serverId, true));
  });
});
