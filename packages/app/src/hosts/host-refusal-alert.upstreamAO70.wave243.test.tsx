/** @vitest-environment jsdom */

import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonHelloRejection } from "@getpaseo/client/internal/daemon-client";

interface MockColors {
  [key: string]: string | { red: Record<number, string> };
  palette: { red: Record<number, string> };
}

interface MockTheme {
  borderRadius: Record<string, number>;
  borderWidth: Record<number, number>;
  colors: MockColors;
  fontSize: Record<string, number>;
  fontWeight: Record<string, string>;
  opacity: Record<number, number>;
  spacing: Record<number, number>;
}

const mocks = vi.hoisted(() => ({
  addHost: vi.fn(),
  electron: false,
  routerPush: vi.fn(),
  runProbeCycleNow: vi.fn(async () => undefined),
  t: (key: string) => {
    const values: Record<string, string> = {
      "hostRefusal.pairingRequired.title": "Pairing required",
      "hostRefusal.pairingRequired.description": "Pair this device.",
      "hostRefusal.shortStatus.pairingRequired": "Pairing required",
      "hostRefusal.actions.pairLink": "Paste pairing link",
      "hostRefusal.actions.enterPassword": "Enter password",
      "hostRefusal.updateRequired.title": "Update required",
      "hostRefusal.updateRequired.incompatibleDescription": "Update the app.",
      "hostRefusal.shortStatus.updateRequired": "Update required",
      "hostRefusal.actions.checkForUpdates": "Check for updates",
      "common.actions.back": "Back",
      "settings.host.pairDevices.rowTitle": "Pair device",
      "devices.relay.title": "Relay pairing",
      "devices.password.setTitle": "Set daemon password",
    };
    return values[key] ?? key;
  },
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: mocks.t }) }));
vi.mock("react-native", () => ({
  Platform: {
    OS: "web",
    select: <T,>(options: { web?: T; default?: T }) => options.web ?? options.default,
  },
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: (theme: MockTheme) => object) => {
      const colors: MockColors = new Proxy(
        { palette: { red: new Proxy({}, { get: () => "#000" }) } },
        { get: (target, key: string) => (key === "palette" ? target.palette : "#000") },
      );
      return factory({
        borderRadius: new Proxy({}, { get: () => 0 }),
        borderWidth: new Proxy({}, { get: () => 1 }),
        colors,
        fontSize: new Proxy({}, { get: () => 14 }),
        fontWeight: new Proxy({}, { get: () => "400" }),
        opacity: new Proxy({}, { get: () => 1 }),
        spacing: new Proxy({}, { get: () => 0 }),
      });
    },
  },
  withUnistyles: (component: React.ComponentType) => component,
}));
vi.mock("lucide-react-native/icons/settings", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/plus", () => ({ default: () => null }));
vi.mock("@/constants/platform", () => ({ getIsElectron: () => mocks.electron, isWeb: true }));
vi.mock("@/hosts/add-host", () => ({ useAddHost: () => mocks.addHost }));
vi.mock("@/hosts/host-refusal-sheet-state", () => ({ openHostRefusalSheet: vi.fn() }));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ runProbeCycleNow: mocks.runProbeCycleNow }),
}));
vi.mock("@/utils/host-routes", () => ({ buildSettingsSectionRoute: () => "/settings/about" }));
vi.mock("expo-router", () => ({ useRouter: () => ({ push: mocks.routerPush }) }));
vi.mock("@/components/ui/alert", () => ({
  Alert: ({
    children,
    description,
    title,
    testID,
  }: {
    children?: React.ReactNode;
    description?: React.ReactNode;
    title?: string;
    testID?: string;
  }) => (
    <div data-testid={testID} role="alert">
      <strong>{title}</strong>
      {description}
      {children}
    </div>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    testID,
  }: {
    children?: React.ReactNode;
    onPress?: () => void;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/headers/header-toggle-button", () => ({ HeaderToggleButton: () => null }));
vi.mock("@/hosts/host-refusal-body", () => ({
  HostRefusalBody: () => null,
  HostRefusalInlineAlert: () => null,
}));

vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    children,
    header,
    onClose,
    testID,
    visible,
  }: {
    children?: React.ReactNode;
    header?: { title: string; back?: { onPress: () => void; label: string } };
    onClose: () => void;
    testID?: string;
    visible: boolean;
  }) =>
    visible ? (
      <section data-testid={testID}>
        <h2>{header?.title}</h2>
        {header?.back ? (
          <button type="button" onClick={header.back.onPress}>
            {header.back.label}
          </button>
        ) : null}
        <button type="button" data-testid="pair-sheet-close" onClick={onClose}>
          Close
        </button>
        {children}
      </section>
    ) : null,
}));
vi.mock("@/devices/pair-device-section", () => ({
  PairDeviceSection: ({
    onClose,
    onOpenPassword,
  }: {
    onClose: () => void;
    onOpenPassword: () => void;
  }) => (
    <div data-testid="pair-device-section">
      <button type="button" onClick={onOpenPassword}>
        Open password
      </button>
      <button type="button" onClick={onClose}>
        Cancel pairing
      </button>
    </div>
  ),
}));
vi.mock("@/devices/ways-to-connect", () => ({
  WaysToConnect: ({ onOpenRelay }: { onOpenRelay: () => void }) => (
    <div data-testid="ways-to-connect">
      <button type="button" onClick={onOpenRelay}>
        Open relay
      </button>
    </div>
  ),
}));
vi.mock("@/devices/daemon-password-sheet", () => ({
  DaemonPasswordFormContent: ({
    onCancel,
    onCompleted,
  }: {
    onCancel: () => void;
    onCompleted: () => void;
  }) => (
    <div data-testid="daemon-password-content">
      <button type="button" onClick={onCancel}>
        Back to relay
      </button>
      <button type="button" onClick={onCompleted}>
        Password completed
      </button>
    </div>
  ),
}));

import { HostRefusalAlert } from "./host-refusal-alert";
import { PairDeviceHeaderAction } from "@/devices/pair-device-header-action";

const UPDATE_REJECTION: DaemonHelloRejection = { reason: "incompatible_protocol", accepts: [] };
const RETRY_REJECTION: DaemonHelloRejection = { reason: "unsupported_auth", accepts: ["oauth"] };

beforeEach(() => {
  mocks.addHost.mockReset();
  mocks.electron = false;
  mocks.routerPush.mockReset();
  mocks.runProbeCycleNow.mockReset();
  mocks.runProbeCycleNow.mockResolvedValue(undefined);
});
afterEach(() => cleanup());

describe("host refusal alert and pair header action upstream AO70 Wave243", () => {
  it("renders a visible update recovery action and routes it to settings", () => {
    mocks.electron = true;
    render(
      <HostRefusalAlert
        serverId="synthetic-host"
        hostName="Synthetic host"
        rejection={UPDATE_REJECTION}
        testID="update-alert"
      />,
    );

    expect(screen.getByTestId("update-alert").textContent).toContain("Update required");
    fireEvent.click(screen.getByTestId("update-alert-primary-action"));
    expect(mocks.routerPush).toHaveBeenCalledWith("/settings/about");
  });

  it("retries through the visible action without touching a real host", () => {
    render(
      <HostRefusalAlert
        serverId="synthetic-host"
        hostName="Synthetic host"
        rejection={RETRY_REJECTION}
        testID="retry-alert"
      />,
    );
    fireEvent.click(screen.getByTestId("retry-alert-primary-action"));
    expect(mocks.runProbeCycleNow).toHaveBeenCalledWith("synthetic-host", { clearRefusals: true });
  });

  it("mounts the pair sheet, supports relay/password navigation, and cancels", () => {
    render(<PairDeviceHeaderAction serverId="synthetic-host" />);
    fireEvent.click(screen.getByTestId("devices-pair-button"));
    expect(screen.getByTestId("devices-pair-sheet")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Open relay" }));
    expect(screen.getByTestId("devices-relay-pairing")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open password" }));
    expect(screen.getByTestId("devices-pair-password-step")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByTestId("devices-relay-pairing")).not.toBeNull();
    fireEvent.click(screen.getByTestId("pair-sheet-close"));
    expect(screen.queryByTestId("devices-relay-pairing")).toBeNull();
  });
});
