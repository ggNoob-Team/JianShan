/** @vitest-environment jsdom */

import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DaemonPermission } from "@getpaseo/protocol/messages";
import { ConnectedDevicesView } from "./connected-devices-view";

const permission: DaemonPermission = "access.manage";
const connectedSession = {
  sessionId: "session-client",
  socketCount: 1,
  permissions: [permission],
  clientType: "desktop",
  clientVersion: "1.2.3",
  transport: "direct" as const,
  authMethod: "pairing" as const,
  connectedAt: "2026-12-30T00:00:00.000Z",
  remoteIp: "192.0.2.10",
  servesHostLink: false,
  viaSessionId: null,
};
const inboundHost = {
  ...connectedSession,
  sessionId: "session-host",
  servesHostLink: true,
  name: "Build laptop",
};
const outboundHost = {
  registrationId: "registration-1",
  serverId: "remote-host",
  label: "Remote host",
  targetDescription: "relay target",
  status: "error" as const,
  permissions: [permission],
  error: { code: "offline", message: "Connection failed" },
  version: "0.22.4",
  connectedAt: null,
  lastOnlineAt: "2026-12-29T23:00:00.000Z",
};

const observation = {
  ready: Promise.resolve({ sessions: [connectedSession, inboundHost] }),
  subscribe: ({
    snapshot,
  }: {
    snapshot: (value: { sessions: typeof observationSnapshot }) => void;
  }) => {
    snapshot({ sessions: observationSnapshot });
    return () => undefined;
  },
  release: async () => undefined,
};
const observationSnapshot = [connectedSession, inboundHost];
const directoryObservation = {
  ready: Promise.resolve({ hosts: [outboundHost] }),
  subscribe: ({ snapshot }: { snapshot: (value: { hosts: typeof observationHosts }) => void }) => {
    snapshot({ hosts: observationHosts });
    return () => undefined;
  },
  release: async () => undefined,
};
const observationHosts = [outboundHost];
const runtimeClient = {
  observeConnectedClients: () => observation,
  observeHostDirectory: () => directoryObservation,
  observeHosts: () => directoryObservation,
};

vi.mock("react-native", () => ({
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (value: unknown) =>
      typeof value === "function"
        ? value({
            borderRadius: { full: 999 },
            spacing: { 1: 4, 1.5: 6 },
            colors: {
              statusDotSuccess: "green",
              statusDotWarning: "yellow",
              statusDotDanger: "red",
              foregroundExtraMuted: "gray",
              foregroundMuted: "gray",
              foreground: "black",
              destructive: "red",
            },
            fontSize: { sm: 12, base: 16 },
            fontWeight: { normal: "400" },
            fontFamily: { mono: "monospace" },
          })
        : value,
  },
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeSnapshot: () => ({ connectionStatus: "online" }),
  useHostRuntimeClient: () => runtimeClient,
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: { sessions: Record<string, unknown> }) => unknown) =>
    selector({
      sessions: {
        "server-1": {
          serverInfo: {
            permissions: ["access.manage", "daemon.manage"],
            passwordConfigured: false,
            passwordManagedByEnv: false,
            features: {
              connectedClients: true,
              connectedHosts: true,
              daemonPasswordManagement: true,
            },
          },
        },
      },
    }),
}));
vi.mock("@/components/settings", () => ({
  SettingsSection: ({ children, title }: { children?: React.ReactNode; title: string }) => (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  ),
  SettingsCard: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  SettingsRow: ({
    children,
    label,
    hint,
    error,
  }: {
    children?: React.ReactNode;
    label: string;
    hint?: string;
    error?: string;
  }) => (
    <div>
      <span>{label}</span>
      <span>{hint}</span>
      <span>{error}</span>
      {children}
    </div>
  ),
  SettingsDetailRow: ({
    label,
    summary,
    onPress,
    testID,
  }: {
    label: string;
    summary: string;
    onPress?: () => void;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      {label}
      {summary}
    </button>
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
    <div>
      <button type="button" data-testid={testID}>
        {label}
      </button>
      {children}
    </div>
  ),
}));
vi.mock("@/components/ui/status-badge", () => ({
  StatusBadge: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock("./daemon-password-sheet", () => ({
  DaemonPasswordSheet: ({ visible, onClose }: { visible: boolean; onClose: () => void }) =>
    visible ? (
      <div data-testid="password-sheet">
        <button type="button" onClick={onClose}>
          close password sheet
        </button>
      </div>
    ) : null,
}));

afterEach(() => cleanup());

describe("ConnectedDevicesView upstream device interaction", () => {
  it("renders connected clients and hosts, opens and closes password management", async () => {
    render(<ConnectedDevicesView serverId="server-1" />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByTestId("devices-connected-clients-card")).not.toBeNull();
    expect(screen.getByTestId("devices-client-session-client")).not.toBeNull();
    expect(screen.getByTestId("devices-connected-hosts-card")).not.toBeNull();
    expect(screen.getByTestId("devices-outbound-host-registration-1")).not.toBeNull();
    expect(screen.getByText("Connection failed")).not.toBeNull();

    fireEvent.click(screen.getByTestId("devices-password-row"));
    expect(screen.getByTestId("password-sheet")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "close password sheet" }));
    expect(screen.queryByTestId("password-sheet")).toBeNull();
  });
});
