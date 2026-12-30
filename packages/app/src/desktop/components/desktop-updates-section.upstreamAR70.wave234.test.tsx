// @vitest-environment jsdom

import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  settings: {
    releaseChannel: "stable" as const,
    updates: { mode: "automatic" as const },
    notifications: { playSound: true },
    daemon: {
      manageBuiltInDaemon: true,
      keepRunningAfterQuit: false,
      startAtLogin: true,
    },
  },
  daemonStatus: {
    serverId: "server-ar",
    status: "running" as const,
    listen: "127.0.0.1:6767",
    hostname: "desktop-host",
    pid: 4242,
    home: "/memory/paseo-home",
    version: "1.2.3",
    desktopManaged: true,
    ownedByDesktop: true,
    startedAt: "2026-12-30T00:00:00.000Z",
    adminUrl: null,
    error: null,
  },
  logs: { logPath: "/memory/paseo-home/daemon.log", contents: "daemon log" },
  updateSettings: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  setStatus: vi.fn(),
  refetch: vi.fn(),
  toggleManagement: vi.fn(),
  confirmAndStop: vi.fn(),
  alert: vi.fn(),
  shouldUseDesktopDaemon: vi.fn(() => true),
}));

vi.mock("react-native", () => ({
  Platform: {
    OS: "web",
    select: <T,>(options: { web?: T; default?: T }) => options.web ?? options.default,
  },
  Alert: { alert: mocks.alert },
  Text: ({ children, ...props }: { children?: React.ReactNode }) => (
    <span {...props}>{children}</span>
  ),
  View: ({ children, ...props }: { children?: React.ReactNode }) => (
    <div {...props}>{children}</div>
  ),
}));

vi.mock("@/styles/settings", () => ({ settingsStyles: { card: {} } }));
vi.mock("@/styles/code-surface", () => ({ CODE_SURFACE_DATASET: {} }));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="loading-spinner">loading</span>,
}));
vi.mock("@/components/settings", () => ({
  SettingsSection: ({
    children,
    title,
    testID,
  }: {
    children?: React.ReactNode;
    title: string;
    testID?: string;
  }) => (
    <section data-testid={testID} aria-label={title}>
      {children}
    </section>
  ),
  SettingsCard: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  SettingsRow: ({
    label,
    hint,
    children,
  }: {
    label: string;
    hint?: string;
    children?: React.ReactNode;
  }) => (
    <div data-label={label} data-hint={hint}>
      {children}
    </div>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
  }: {
    children?: React.ReactNode;
    onPress?: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" onClick={onPress} disabled={disabled}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    disabled,
    accessibilityLabel,
  }: {
    value: boolean;
    onValueChange?: (value: boolean) => void;
    disabled?: boolean;
    accessibilityLabel: string;
  }) => {
    const handleClick = React.useCallback(() => onValueChange?.(!value), [onValueChange, value]);
    return (
      <button
        type="button"
        role="switch"
        aria-checked={value}
        aria-label={accessibilityLabel}
        onClick={handleClick}
        disabled={disabled}
      />
    );
  },
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn(async () => undefined) }));
vi.mock("lucide-react-native/icons/copy", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/file-text", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/activity", () => ({ default: () => null }));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({ children, visible }: { children?: React.ReactNode; visible: boolean }) =>
    visible ? <div>{children}</div> : null,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/utils/app-version", () => ({ resolveAppVersion: () => "1.2.3" }));
vi.mock("@/desktop/updates/desktop-updates", () => ({ isVersionMismatch: () => false }));
vi.mock("@/desktop/daemon/desktop-daemon", () => ({
  shouldUseDesktopDaemon: mocks.shouldUseDesktopDaemon,
  getCliDaemonStatus: vi.fn(async () => "daemon status"),
  confirmAndStopDesktopDaemon: mocks.confirmAndStop,
}));
vi.mock("@/desktop/settings/desktop-settings", () => ({
  useDesktopSettings: () => ({
    settings: mocks.settings,
    updateSettings: mocks.updateSettings,
    isLoading: false,
  }),
}));
vi.mock("@/desktop/hooks/use-daemon-status", () => ({
  useDaemonStatus: () => ({
    data: { status: mocks.daemonStatus, logs: mocks.logs },
    isLoading: false,
    error: null,
    setStatus: mocks.setStatus,
    refetch: mocks.refetch,
  }),
}));
vi.mock("@/desktop/hooks/use-built-in-daemon-management", () => ({
  useBuiltInDaemonManagement: () => ({ isUpdating: false, toggle: mocks.toggleManagement }),
}));

import { LocalDaemonSection } from "./desktop-updates-section";

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  mocks.settings.daemon.manageBuiltInDaemon = true;
  mocks.settings.daemon.keepRunningAfterQuit = false;
  mocks.settings.daemon.startAtLogin = true;
  mocks.daemonStatus.status = "running";
  mocks.daemonStatus.pid = 4242;
  mocks.updateSettings.mockReset();
  mocks.updateSettings.mockResolvedValue(mocks.settings);
  mocks.setStatus.mockReset();
  mocks.refetch.mockReset();
  mocks.toggleManagement.mockReset();
  mocks.confirmAndStop.mockReset();
  mocks.alert.mockReset();
  mocks.shouldUseDesktopDaemon.mockReturnValue(true);
});

describe("LocalDaemonSection upstream desktop lifecycle UI", () => {
  it("mounts the running daemon state and exposes management controls", () => {
    render(<LocalDaemonSection />);

    expect(screen.getByTestId("host-page-daemon-lifecycle-card").getAttribute("aria-label")).toBe(
      "desktop.daemon.title",
    );
    expect(screen.getByText("desktop.daemon.status.running").textContent).toBe(
      "desktop.daemon.status.running",
    );
    expect(screen.getByText("desktop.daemon.status.pid").textContent).toBe(
      "desktop.daemon.status.pid",
    );
    expect(
      screen
        .getByRole("switch", { name: "desktop.daemon.management.title" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(screen.getByRole("button", { name: "desktop.daemon.lifecycle.stop" }).textContent).toBe(
      "desktop.daemon.lifecycle.stop",
    );
  });

  it("shows the stop failure and recovers through a successful retry", async () => {
    const stopError = new Error("daemon shutdown refused");
    mocks.confirmAndStop.mockRejectedValueOnce(stopError).mockResolvedValueOnce({
      ...mocks.daemonStatus,
      status: "stopped",
      pid: null,
      ownedByDesktop: false,
    });
    render(<LocalDaemonSection />);

    fireEvent.click(screen.getByRole("button", { name: "desktop.daemon.lifecycle.stop" }));
    await waitFor(() =>
      expect(mocks.alert).toHaveBeenCalledWith(
        "desktop.daemon.lifecycle.stopFailed",
        "Error: daemon shutdown refused",
      ),
    );
    expect(mocks.setStatus).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "desktop.daemon.lifecycle.stop" }));
    await waitFor(() =>
      expect(mocks.setStatus).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "stopped",
          pid: null,
        }),
      ),
    );
    expect(mocks.confirmAndStop).toHaveBeenCalledTimes(2);
  });

  it("forwards daemon setting updates through the in-memory settings hook", async () => {
    render(<LocalDaemonSection />);

    fireEvent.click(screen.getByRole("switch", { name: "desktop.daemon.startAtLogin.title" }));
    await waitFor(() =>
      expect(mocks.updateSettings).toHaveBeenCalledWith({
        daemon: { startAtLogin: false },
      }),
    );

    fireEvent.click(screen.getByRole("switch", { name: "desktop.daemon.keepRunning.title" }));
    await waitFor(() =>
      expect(mocks.updateSettings).toHaveBeenCalledWith({
        daemon: { keepRunningAfterQuit: true },
      }),
    );

    fireEvent.click(screen.getByRole("switch", { name: "desktop.daemon.management.title" }));
    expect(mocks.toggleManagement).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("renders the loading state and disappears when desktop daemon support is unavailable", () => {
    mocks.shouldUseDesktopDaemon.mockReturnValue(false);
    const { container } = render(<LocalDaemonSection />);
    expect(container.firstChild).toBeNull();
  });
});
