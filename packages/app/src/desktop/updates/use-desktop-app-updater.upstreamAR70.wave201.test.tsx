// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  DesktopAppUpdateCheckResult,
  DesktopAppUpdateDownloadProgress,
  DesktopAppUpdateInstallResult,
} from "@/desktop/updates/desktop-updates";
import type { DesktopSettings } from "@/desktop/settings/desktop-settings";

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
  } satisfies DesktopSettings,
  checkDesktopAppUpdate:
    vi.fn<
      (input: {
        releaseChannel: "stable" | "nightly";
        intent: "automatic" | "manual";
      }) => Promise<DesktopAppUpdateCheckResult>
    >(),
  installDesktopAppUpdate:
    vi.fn<
      (input: { releaseChannel: "stable" | "nightly" }) => Promise<DesktopAppUpdateInstallResult>
    >(),
  subscribeDesktopAppUpdateDownloadProgress:
    vi.fn<
      (handler: (progress: DesktopAppUpdateDownloadProgress | null) => void) => Promise<() => void>
    >(),
  shouldShowDesktopUpdateSection: vi.fn(() => true),
  reportError: vi.fn(),
}));

vi.mock("@/desktop/updates/desktop-updates", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/desktop/updates/desktop-updates")>();
  return {
    ...actual,
    checkDesktopAppUpdate: mocks.checkDesktopAppUpdate,
    installDesktopAppUpdate: mocks.installDesktopAppUpdate,
    subscribeDesktopAppUpdateDownloadProgress: mocks.subscribeDesktopAppUpdateDownloadProgress,
    shouldShowDesktopUpdateSection: mocks.shouldShowDesktopUpdateSection,
  };
});

vi.mock("@/desktop/settings/desktop-settings", () => ({
  useDesktopSettings: () => ({
    settings: mocks.settings,
    isLoading: false,
    isSaving: false,
    error: null,
    updateSettings: vi.fn(),
  }),
}));

vi.mock("@/desktop/hooks/desktop-ipc-error", () => ({
  useDesktopIpcErrorReporter: () => mocks.reportError,
}));

let useDesktopAppUpdater: (typeof import("./use-desktop-app-updater"))["useDesktopAppUpdater"];

const pendingCheck = (): {
  promise: Promise<DesktopAppUpdateCheckResult>;
  resolve(result: DesktopAppUpdateCheckResult): void;
} => {
  let resolvePromise!: (result: DesktopAppUpdateCheckResult) => void;
  const promise = new Promise<DesktopAppUpdateCheckResult>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
};

const availableUpdate = (): DesktopAppUpdateCheckResult => ({
  hasUpdate: true,
  readyToInstall: false,
  downloading: true,
  currentVersion: "1.2.3",
  latestVersion: "1.2.4",
  body: "Bug fixes",
  date: "2026-12-30T00:00:00.000Z",
  errorMessage: null,
});

const progress = (): DesktopAppUpdateDownloadProgress => ({
  version: "1.2.4",
  percent: 42,
  transferred: 420,
  total: 1000,
  bytesPerSecond: 100,
});

beforeEach(async () => {
  vi.resetModules();
  mocks.settings.updates.mode = "automatic";
  mocks.checkDesktopAppUpdate.mockReset();
  mocks.checkDesktopAppUpdate.mockResolvedValue({
    hasUpdate: false,
    readyToInstall: false,
    downloading: false,
    currentVersion: "1.2.3",
    latestVersion: "1.2.3",
    body: null,
    date: null,
    errorMessage: null,
  });
  mocks.installDesktopAppUpdate.mockReset();
  mocks.subscribeDesktopAppUpdateDownloadProgress.mockReset();
  mocks.shouldShowDesktopUpdateSection.mockReturnValue(true);
  mocks.reportError.mockReset();
  mocks.subscribeDesktopAppUpdateDownloadProgress.mockResolvedValue(() => undefined);
  ({ useDesktopAppUpdater } = await import("./use-desktop-app-updater"));
});

describe("useDesktopAppUpdater upstream hook behavior", () => {
  it("renders checking then pending state from the automatic update event flow", async () => {
    const check = pendingCheck();
    mocks.checkDesktopAppUpdate.mockReturnValueOnce(check.promise);
    const { result } = renderHook(() => useDesktopAppUpdater());

    expect(result.current.isDesktopApp).toBe(true);
    expect(result.current.updateMode).toBe("automatic");
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.checkDesktopAppUpdate).toHaveBeenCalledExactlyOnceWith({
      releaseChannel: "stable",
      intent: "automatic",
    });

    await act(async () => {
      check.resolve(availableUpdate());
      await check.promise;
    });

    expect(result.current.status).toBe("pending");
    expect(result.current.availableUpdate).toEqual(availableUpdate());
    expect(result.current.isChecking).toBe(false);
    expect(result.current.errorMessage).toBeNull();
  });

  it("forwards download progress, exposes install failure, and allows a successful retry", async () => {
    mocks.checkDesktopAppUpdate.mockResolvedValueOnce(availableUpdate());
    const cleanup = vi.fn();
    let progressHandler: ((value: DesktopAppUpdateDownloadProgress | null) => void) | undefined;
    mocks.subscribeDesktopAppUpdateDownloadProgress.mockImplementationOnce(async (handler) => {
      progressHandler = handler;
      return cleanup;
    });
    const { result } = renderHook(() => useDesktopAppUpdater());
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(progressHandler).toBeTypeOf("function");
    await act(async () => {
      progressHandler?.(progress());
    });
    expect(result.current.downloadProgress).toEqual(progress());
    expect(result.current.status).toBe("pending");

    const installFailure = new Error("installer unavailable");
    mocks.installDesktopAppUpdate.mockRejectedValueOnce(installFailure);
    await act(async () => {
      await result.current.installUpdate();
    });

    expect(result.current.status).toBe("error");
    expect(result.current.errorMessage).toBe("installer unavailable");
    expect(result.current.isInstalling).toBe(false);
    expect(result.current.downloadProgress).toBeNull();
    expect(mocks.reportError).toHaveBeenCalledExactlyOnceWith({
      error: installFailure,
      message: expect.any(String),
      logLabel: "[DesktopUpdater] Failed to install app update",
    });

    mocks.installDesktopAppUpdate.mockResolvedValueOnce({
      installed: true,
      version: "1.2.4",
      message: "Restarting",
    });
    await act(async () => {
      await result.current.installUpdate();
    });
    expect(result.current.status).toBe("installed");
    expect(result.current.errorMessage).toBeNull();
    expect(result.current.availableUpdate).toBeNull();
    expect(mocks.installDesktopAppUpdate).toHaveBeenCalledTimes(2);
  });

  it("releases the shared Electron progress listener on final unmount and ignores late events", async () => {
    const cleanup = vi.fn();
    let progressHandler: ((value: DesktopAppUpdateDownloadProgress | null) => void) | undefined;
    mocks.subscribeDesktopAppUpdateDownloadProgress.mockImplementationOnce(async (handler) => {
      progressHandler = handler;
      return cleanup;
    });
    const { result, unmount } = renderHook(() => useDesktopAppUpdater());
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      progressHandler?.(progress());
    });
    expect(result.current.downloadProgress).toEqual(progress());

    unmount();
    expect(cleanup).toHaveBeenCalledExactlyOnceWith();

    await act(async () => {
      progressHandler?.(null);
    });
    expect(cleanup).toHaveBeenCalledExactlyOnceWith();
  });
});
