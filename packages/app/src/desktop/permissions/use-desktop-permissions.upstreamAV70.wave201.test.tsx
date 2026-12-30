/** @vitest-environment jsdom */

import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopPermissionSnapshot, DesktopPermissionStatus } from "./desktop-permissions";

const mocks = vi.hoisted(() => ({
  shouldShowDesktopPermissionSection: vi.fn<() => boolean>(),
  getDesktopPermissionSnapshot: vi.fn<() => Promise<DesktopPermissionSnapshot>>(),
  requestDesktopPermission:
    vi.fn<(input: { kind: "notifications" | "microphone" }) => Promise<DesktopPermissionStatus>>(),
  sendOsNotification: vi.fn<(payload: { title: string; body: string }) => Promise<boolean>>(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "desktop.permissions.empty.notifications": "Notification status is empty.",
        "desktop.permissions.empty.microphone": "Microphone status is empty.",
        "settings.permissions.title": "Desktop permissions",
        "settings.permissions.microphone": "Microphone",
        "settings.permissions.refresh": "Refresh",
        "settings.permissions.refreshing": "Refreshing",
        "settings.permissions.refreshAccessibility": "Refresh desktop permissions",
        "settings.permissions.actions.granted": "Granted",
        "settings.permissions.actions.request": "Request",
        "settings.permissions.actions.requesting": "Requesting",
      })[key] ?? key,
  }),
}));

vi.mock("@/desktop/permissions/desktop-permissions", () => ({
  getDesktopPermissionSnapshot: mocks.getDesktopPermissionSnapshot,
  requestDesktopPermission: mocks.requestDesktopPermission,
  shouldShowDesktopPermissionSection: mocks.shouldShowDesktopPermissionSection,
}));

vi.mock("@/utils/os-notifications", () => ({
  sendOsNotification: mocks.sendOsNotification,
}));

vi.mock("react-native", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  View: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: (theme: Record<string, unknown>) => object) =>
      factory({
        colors: new Proxy({}, { get: () => "#000" }),
        borderRadius: new Proxy({}, { get: () => 0 }),
        fontSize: new Proxy({}, { get: () => 12 }),
        iconSize: new Proxy({}, { get: () => 16 }),
        spacing: new Proxy({}, { get: () => 4 }),
      }),
  },
  withUnistyles: (component: React.ComponentType<Record<string, unknown>>) => component,
}));

vi.mock("lucide-react-native/icons/check", () => ({
  default: () => <span data-testid="permission-check" />,
}));

vi.mock("lucide-react-native/icons/rotate-cw", () => ({
  default: () => <span data-testid="permission-refresh-icon" />,
}));

vi.mock("@/components/settings", () => ({
  SettingsCard: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  SettingsRow: ({
    children,
    hint,
    label,
  }: {
    children?: React.ReactNode;
    hint?: React.ReactNode;
    label?: string;
  }) => (
    <div>
      <span>{label}</span>
      {hint ? <span>{hint}</span> : null}
      {children}
    </div>
  ),
  SettingsSection: ({
    children,
    title,
    trailing,
  }: {
    children?: React.ReactNode;
    title: string;
    trailing?: React.ReactNode;
  }) => (
    <section>
      <h2>{title}</h2>
      {trailing}
      {children}
    </section>
  ),
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({
    accessibilityLabel,
    children,
    disabled,
    onPress,
  }: {
    accessibilityLabel?: string;
    children?: React.ReactNode;
    disabled?: boolean;
    onPress?: () => void;
  }) => (
    <button type="button" aria-label={accessibilityLabel} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));

import { DesktopPermissionsSection } from "@/desktop/components/desktop-permissions-section";
import { useDesktopPermissions } from "./use-desktop-permissions";

function snapshot(
  notifications: DesktopPermissionStatus = {
    state: "prompt",
    detail: "Notification permission is pending.",
  },
  microphone: DesktopPermissionStatus = {
    state: "denied",
    detail: "Microphone permission is denied.",
  },
): DesktopPermissionSnapshot {
  return { checkedAt: 100, notifications, microphone };
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: Error): void;
} {
  let resolvePromise: ((value: T) => void) | undefined;
  let rejectPromise: ((error: Error) => void) | undefined;
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return {
    promise,
    resolve(value: T) {
      if (!resolvePromise) throw new Error("Deferred resolver was not initialized");
      resolvePromise(value);
    },
    reject(error: Error) {
      if (!rejectPromise) throw new Error("Deferred rejecter was not initialized");
      rejectPromise(error);
    },
  };
}

beforeEach(() => {
  mocks.shouldShowDesktopPermissionSection.mockReturnValue(true);
  mocks.getDesktopPermissionSnapshot.mockResolvedValue(snapshot());
  mocks.requestDesktopPermission.mockResolvedValue({
    state: "granted",
    detail: "Permission granted.",
  });
  mocks.sendOsNotification.mockResolvedValue(true);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useDesktopPermissions", () => {
  it("loads the desktop snapshot on mount and exposes refresh state after completion", async () => {
    const view = renderHook(() => useDesktopPermissions());

    expect(view.result.current.isDesktopApp).toBe(true);
    expect(view.result.current.snapshot).toBeNull();
    expect(view.result.current.isRefreshing).toBe(true);

    await waitFor(() => expect(view.result.current.snapshot).toEqual(snapshot()));
    expect(view.result.current.isRefreshing).toBe(false);
    expect(mocks.getDesktopPermissionSnapshot).toHaveBeenCalledTimes(1);
  });

  it("does not call permission APIs outside the desktop app", async () => {
    mocks.shouldShowDesktopPermissionSection.mockReturnValue(false);
    const view = renderHook(() => useDesktopPermissions());

    await act(async () => {
      await view.result.current.refreshPermissions();
      await view.result.current.requestPermission("microphone");
      await view.result.current.sendTestNotification();
    });

    expect(view.result.current.isDesktopApp).toBe(false);
    expect(view.result.current.snapshot).toBeNull();
    expect(view.result.current.isRefreshing).toBe(false);
    expect(view.result.current.requestingPermission).toBeNull();
    expect(view.result.current.testNotificationState).toEqual({ status: "idle" });
    expect(mocks.getDesktopPermissionSnapshot).not.toHaveBeenCalled();
    expect(mocks.requestDesktopPermission).not.toHaveBeenCalled();
    expect(mocks.sendOsNotification).not.toHaveBeenCalled();
  });

  it("updates only the requested permission, refreshes, and releases the busy state", async () => {
    const view = renderHook(() => useDesktopPermissions());
    await waitFor(() => expect(view.result.current.snapshot).toEqual(snapshot()));
    mocks.getDesktopPermissionSnapshot.mockResolvedValue(
      snapshot(
        { state: "prompt", detail: "Notification permission is pending." },
        { state: "granted", detail: "Microphone permission is granted." },
      ),
    );
    mocks.requestDesktopPermission.mockResolvedValue({
      state: "granted",
      detail: "Microphone permission is granted.",
    });

    await act(async () => {
      await view.result.current.requestPermission("microphone");
    });

    expect(mocks.requestDesktopPermission).toHaveBeenCalledWith({ kind: "microphone" });
    expect(mocks.getDesktopPermissionSnapshot).toHaveBeenCalledTimes(2);
    expect(view.result.current.requestingPermission).toBeNull();
    expect(view.result.current.snapshot).toEqual(
      snapshot(
        { state: "prompt", detail: "Notification permission is pending." },
        { state: "granted", detail: "Microphone permission is granted." },
      ),
    );
  });

  it("recovers from a request failure by clearing busy state and refreshing the visible snapshot", async () => {
    const view = renderHook(() => useDesktopPermissions());
    await waitFor(() => expect(view.result.current.snapshot).toEqual(snapshot()));
    const failure = new Error("permission dialog closed");
    mocks.requestDesktopPermission.mockRejectedValue(failure);
    mocks.getDesktopPermissionSnapshot.mockResolvedValue(
      snapshot(undefined, { state: "prompt", detail: "Try again." }),
    );

    await act(async () => {
      await view.result.current.requestPermission("microphone");
    });

    expect(mocks.requestDesktopPermission).toHaveBeenCalledTimes(1);
    expect(mocks.getDesktopPermissionSnapshot).toHaveBeenCalledTimes(2);
    expect(view.result.current.requestingPermission).toBeNull();
    expect(view.result.current.snapshot?.microphone).toEqual({
      state: "prompt",
      detail: "Try again.",
    });
  });

  it("reports test notification success, refusal, and thrown failure as visible states", async () => {
    const view = renderHook(() => useDesktopPermissions());

    await act(async () => {
      await view.result.current.sendTestNotification();
    });
    expect(view.result.current.testNotificationState).toEqual({ status: "success" });
    expect(mocks.sendOsNotification).toHaveBeenCalledWith({
      title: "desktop.permissions.testNotification.title",
      body: "desktop.permissions.testNotification.body",
    });

    mocks.sendOsNotification.mockResolvedValue(false);
    await act(async () => {
      await view.result.current.sendTestNotification();
    });
    expect(view.result.current.testNotificationState).toEqual({
      status: "error",
      message: "desktop.permissions.testNotification.notDelivered",
    });

    mocks.sendOsNotification.mockRejectedValue(new Error("bridge unavailable"));
    await act(async () => {
      await view.result.current.sendTestNotification();
    });
    expect(view.result.current.testNotificationState).toEqual({
      status: "error",
      message: "desktop.permissions.testNotification.failed",
    });
  });

  it("does not publish late permission results after the hook is released", async () => {
    const pending = deferred<DesktopPermissionSnapshot>();
    mocks.getDesktopPermissionSnapshot.mockReturnValue(pending.promise);
    const view = renderHook(() => useDesktopPermissions());
    view.unmount();

    await act(async () => {
      pending.resolve(snapshot(undefined, { state: "granted", detail: "late" }));
      await pending.promise;
    });

    expect(mocks.getDesktopPermissionSnapshot).toHaveBeenCalledTimes(1);
    expect(view.result.current.snapshot).toBeNull();
  });
});

describe("DesktopPermissionsSection", () => {
  it("renders nothing and does not start refresh outside the desktop app", () => {
    mocks.shouldShowDesktopPermissionSection.mockReturnValue(false);

    const view = render(<DesktopPermissionsSection />);

    expect(view.container.innerHTML).toBe("");
    expect(mocks.getDesktopPermissionSnapshot).not.toHaveBeenCalled();
  });

  it("shows the real permission row, disables it while requesting, and shows granted recovery", async () => {
    const request = deferred<DesktopPermissionStatus>();
    mocks.requestDesktopPermission.mockReturnValue(request.promise);
    mocks.getDesktopPermissionSnapshot
      .mockResolvedValueOnce(snapshot())
      .mockResolvedValue(
        snapshot(undefined, { state: "granted", detail: "Microphone permission is granted." }),
      );
    render(<DesktopPermissionsSection />);

    await waitFor(() => expect(screen.getByText("Microphone").textContent).toBe("Microphone"));
    const requestButton = screen.getByRole("button", { name: "Request" });
    expect(requestButton.hasAttribute("disabled")).toBe(false);

    fireEvent.click(requestButton);
    expect(screen.getByRole("button", { name: "Requesting" }).hasAttribute("disabled")).toBe(true);

    await act(async () => {
      request.resolve({ state: "granted", detail: "Microphone permission is granted." });
      await request.promise;
    });
    await waitFor(() => expect(screen.getByText("Granted").textContent).toBe("Granted"));
    expect(screen.queryByRole("button", { name: "Requesting" })).toBeNull();
    expect(mocks.requestDesktopPermission).toHaveBeenCalledWith({ kind: "microphone" });
  });

  it("keeps the request action available after a rejected request and exposes refreshed detail", async () => {
    mocks.requestDesktopPermission.mockRejectedValue(new Error("dialog dismissed"));
    mocks.getDesktopPermissionSnapshot.mockResolvedValue(
      snapshot(undefined, { state: "denied", detail: "Microphone permission is denied." }),
    );
    render(<DesktopPermissionsSection />);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Request" }).hasAttribute("disabled")).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Request" }));

    await waitFor(() =>
      expect(screen.getByText("Microphone permission is denied.").textContent).toBe(
        "Microphone permission is denied.",
      ),
    );
    expect(screen.getByRole("button", { name: "Request" }).hasAttribute("disabled")).toBe(false);
  });
});
