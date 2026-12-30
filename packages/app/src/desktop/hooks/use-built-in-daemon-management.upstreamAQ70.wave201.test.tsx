/** @vitest-environment jsdom */
import React, { type PropsWithChildren } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { DesktopDaemonStatus } from "@/desktop/daemon/desktop-daemon";
import type { DesktopSettings } from "@/desktop/settings/desktop-settings";
import { useBuiltInDaemonManagement } from "./use-built-in-daemon-management";

const mocks = vi.hoisted(() => ({
  startDesktopDaemon: vi.fn(),
  stopDesktopDaemon: vi.fn(),
  confirmDialog: vi.fn(),
  reportError: vi.fn(),
  upsertDesktopDaemonConnection: vi.fn(),
  getHostRuntimeStore: vi.fn(),
}));

vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>();
  return { ...actual, useTranslation: () => ({ t: (key: string) => key }) };
});
vi.mock("@/desktop/daemon/desktop-daemon", () => ({
  startDesktopDaemon: mocks.startDesktopDaemon,
  stopDesktopDaemon: mocks.stopDesktopDaemon,
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirmDialog }));
vi.mock("@/desktop/hooks/desktop-ipc-error", () => ({
  useDesktopIpcErrorReporter: () => mocks.reportError,
}));
vi.mock("@/runtime/host-runtime", () => ({ getHostRuntimeStore: mocks.getHostRuntimeStore }));
vi.mock("@/runtime/daemon-start-service", () => ({
  upsertDesktopDaemonConnection: mocks.upsertDesktopDaemonConnection,
}));

const settings = (manageBuiltInDaemon: boolean): DesktopSettings["daemon"] => ({
  manageBuiltInDaemon,
  keepRunningAfterQuit: false,
  startAtLogin: false,
});

function daemonStatus(overrides: Partial<DesktopDaemonStatus> = {}): DesktopDaemonStatus {
  return {
    serverId: "desktop-server",
    status: "running",
    listen: "127.0.0.1:6767",
    ownerEndpoint: undefined,
    hostname: "offline-host",
    pid: 44001,
    home: "/offline/paseo-home",
    version: "0.22.4",
    desktopManaged: true,
    ownedByDesktop: true,
    startedAt: "2026-12-30T00:00:00.000Z",
    adminUrl: null,
    error: null,
    ...overrides,
  };
}

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  return function Wrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

function renderManagement(
  manageBuiltInDaemon: boolean,
  daemon: DesktopDaemonStatus | null = daemonStatus(),
) {
  const state = {
    status: daemon,
    settings: settings(manageBuiltInDaemon),
    updateSettings: vi.fn(async () => undefined),
    setStatus: vi.fn<(status: DesktopDaemonStatus) => void>(),
    refreshStatus: vi.fn<() => void>(),
  };
  const rendered = renderHook(
    () =>
      useBuiltInDaemonManagement({
        daemonStatus: state.status,
        settings: state.settings,
        updateSettings: state.updateSettings,
        setStatus: state.setStatus,
        refreshStatus: state.refreshStatus,
      }),
    { wrapper: createWrapper() },
  );
  return { ...rendered, state };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.confirmDialog.mockResolvedValue(true);
  mocks.upsertDesktopDaemonConnection.mockResolvedValue({ ok: true });
  mocks.getHostRuntimeStore.mockReturnValue({ hosts: [] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useBuiltInDaemonManagement upstream AQ70 Wave201", () => {
  test("enables the built-in daemon, registers the returned connection, and releases pending state", async () => {
    const nextStatus = daemonStatus({ status: "running", serverId: "new-server" });
    mocks.startDesktopDaemon.mockResolvedValue(nextStatus);
    const { result, state } = renderManagement(false, daemonStatus({ status: "stopped" }));

    await act(async () => {
      await result.current.enable();
    });

    expect(state.updateSettings).toHaveBeenCalledWith({ manageBuiltInDaemon: true });
    expect(mocks.startDesktopDaemon).toHaveBeenCalledOnce();
    expect(mocks.upsertDesktopDaemonConnection).toHaveBeenCalledWith({ hosts: [] }, nextStatus);
    expect(state.setStatus).toHaveBeenCalledWith(nextStatus);
    expect(state.refreshStatus).toHaveBeenCalledOnce();
    expect(result.current.isUpdating).toBe(false);
    expect(mocks.reportError).not.toHaveBeenCalled();
  });

  test("surfaces a start failure, releases the mutation, and recovers on the next enable", async () => {
    const startFailure = new Error("offline daemon start");
    mocks.startDesktopDaemon
      .mockRejectedValueOnce(startFailure)
      .mockResolvedValueOnce(daemonStatus());
    const { result, state } = renderManagement(false, daemonStatus({ status: "stopped" }));

    await act(async () => {
      await result.current.enable();
    });
    await waitFor(() => expect(result.current.isUpdating).toBe(false));

    expect(mocks.reportError).toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.any(Error) }),
    );
    expect(state.setStatus).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.enable();
    });

    expect(mocks.startDesktopDaemon).toHaveBeenCalledTimes(2);
    expect(state.setStatus).toHaveBeenCalledOnce();
    expect(state.refreshStatus).toHaveBeenCalledOnce();
    expect(result.current.isUpdating).toBe(false);
  });

  test("does not stop or persist when the pause confirmation is cancelled", async () => {
    mocks.confirmDialog.mockResolvedValue(false);
    const { result, state } = renderManagement(true);

    await act(async () => {
      result.current.toggle();
    });
    await waitFor(() => expect(result.current.isUpdating).toBe(false));

    expect(mocks.confirmDialog).toHaveBeenCalledOnce();
    expect(state.updateSettings).not.toHaveBeenCalled();
    expect(mocks.stopDesktopDaemon).not.toHaveBeenCalled();
    expect(state.setStatus).not.toHaveBeenCalled();
    expect(state.refreshStatus).not.toHaveBeenCalled();
    expect(mocks.reportError).not.toHaveBeenCalled();
  });

  test("persists pause before a stop failure and can force-enable again without confirmation", async () => {
    mocks.stopDesktopDaemon.mockRejectedValue(new Error("offline stop"));
    const { result, state } = renderManagement(true);

    await act(async () => {
      result.current.toggle();
    });
    await waitFor(() => expect(result.current.isUpdating).toBe(false));

    expect(state.updateSettings).toHaveBeenCalledWith({ manageBuiltInDaemon: false });
    expect(mocks.stopDesktopDaemon).toHaveBeenCalledWith("settings");
    expect(mocks.confirmDialog).toHaveBeenCalledOnce();
    expect(state.refreshStatus).not.toHaveBeenCalled();
    expect(mocks.reportError).toHaveBeenCalledOnce();

    mocks.startDesktopDaemon.mockResolvedValue(daemonStatus({ serverId: "recovered-server" }));
    await act(async () => {
      await result.current.enable();
    });

    expect(mocks.confirmDialog).toHaveBeenCalledOnce();
    expect(mocks.startDesktopDaemon).toHaveBeenCalledOnce();
    expect(state.updateSettings).toHaveBeenLastCalledWith({ manageBuiltInDaemon: true });
    expect(state.setStatus).toHaveBeenCalledOnce();
    expect(result.current.isUpdating).toBe(false);
  });
});
