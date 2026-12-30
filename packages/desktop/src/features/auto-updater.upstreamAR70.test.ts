import { EventEmitter } from "node:events";
import { beforeAll, describe, expect, it, vi } from "vitest";

interface UpdateInfo {
  version: string;
  releaseNotes?: string;
  releaseDate?: string;
}
interface InMemoryWindow {
  isDestroyed(): boolean;
  setProgressBar(value: number): void;
  webContents: { send(channel: string, payload: unknown): void };
}
type CheckResult = { isUpdateAvailable: boolean; updateInfo: UpdateInfo } | null;
type CheckPlan = CheckResult | Error | { kind: "deferred"; promise: Promise<CheckResult> };

const { appMock, browserWindowMock, updaterMock } = vi.hoisted(() => {
  const listeners = new Map<string, Set<(value: unknown) => void>>();
  const updater = {
    autoDownload: false,
    autoRunAppAfterInstall: false,
    autoInstallOnAppQuit: false,
    allowPrerelease: false,
    allowDowngrade: true,
    channel: null as string | null,
    logger: {
      debug: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
    },
    checkForUpdates: vi.fn(),
    downloadUpdate: vi.fn(),
    quitAndInstall: vi.fn(),
    setFeedURL: vi.fn(),
    on(event: string, listener: (value: unknown) => void): void {
      let eventListeners = listeners.get(event);
      if (!eventListeners) {
        eventListeners = new Set();
        listeners.set(event, eventListeners);
      }
      eventListeners.add(listener);
    },
    removeListener(event: string, listener: (value: unknown) => void): void {
      listeners.get(event)?.delete(listener);
    },
    removeAllListeners(): void {
      listeners.clear();
    },
    emit(event: string, value: unknown): void {
      for (const listener of listeners.get(event) ?? []) listener(value);
    },
    listenerCount(event: string): number {
      return listeners.get(event)?.size ?? 0;
    },
    plans: [] as CheckPlan[],
    downloadedVersion: null as string | null,
  };

  updater.checkForUpdates.mockImplementation(async () => {
    const plan = updater.plans.shift() ?? null;
    if (plan instanceof Error) {
      updater.emit("error", plan);
      throw plan;
    }
    if (plan && typeof plan === "object" && "kind" in plan && plan.kind === "deferred") {
      return plan.promise;
    }
    return plan;
  });
  updater.downloadUpdate.mockImplementation(async () => {
    if (updater.downloadedVersion === null) {
      throw new Error("test updater has no staged download");
    }
    updater.emit("update-downloaded", { version: updater.downloadedVersion });
  });
  updater.quitAndInstall.mockImplementation(() => ({ started: true }));

  return {
    appMock: {
      getPath: vi.fn(() => "/tmp/paseo-auto-updater-upstream-ar"),
      getVersion: vi.fn(() => "1.2.3"),
      isPackaged: true,
    },
    browserWindowMock: {
      getAllWindows: vi.fn((): InMemoryWindow[] => []),
    },
    updaterMock: updater,
  };
});

vi.mock("electron", () => ({
  app: appMock,
  autoUpdater: undefined,
  BrowserWindow: browserWindowMock,
}));

vi.mock("electron-updater", () => ({ autoUpdater: updaterMock }));

vi.mock("electron-log/main", () => ({
  default: { info: vi.fn(), debug: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

vi.mock("../settings/desktop-settings-electron.js", () => ({
  getDesktopSettingsStore: () => ({
    get: async () => ({
      releaseChannel: "stable",
      updates: { mode: "automatic" },
      notifications: { playSound: true },
      daemon: { manageBuiltInDaemon: true, keepRunningAfterQuit: true },
    }),
  }),
}));

let updaterApi: typeof import("./auto-updater.js");

beforeAll(async () => {
  updaterApi = await import("./auto-updater.js");
});

function loadUpdaterApi(): void {
  updaterMock.removeAllListeners();
  updaterMock.plans.length = 0;
  updaterMock.downloadedVersion = null;
  updaterMock.checkForUpdates.mockClear();
  updaterMock.downloadUpdate.mockClear();
  updaterMock.quitAndInstall.mockClear();
  updaterMock.setFeedURL.mockClear();
}

function deferredCheck(): {
  plan: CheckPlan;
  resolve: (result: CheckResult) => void;
} {
  let resolve!: (result: CheckResult) => void;
  const promise = new Promise<CheckResult>((nextResolve) => {
    resolve = nextResolve;
  });
  return { plan: { kind: "deferred", promise }, resolve };
}

describe("auto-updater upstream state machine", () => {
  it("serializes duplicate checks, recovers after a check error, and clears download UI state", async () => {
    loadUpdaterApi();

    const firstCheck = deferredCheck();
    let resolveFirstCheckStarted!: () => void;
    const firstCheckStarted = new Promise<void>((resolve) => {
      resolveFirstCheckStarted = resolve;
    });
    const firstPlan = firstCheck.plan;
    updaterMock.checkForUpdates.mockImplementationOnce(async () => {
      resolveFirstCheckStarted();
      if (typeof firstPlan === "object" && firstPlan !== null && "kind" in firstPlan) {
        return firstPlan.promise;
      }
      throw new Error("expected the first check to be deferred");
    });
    const firstRequest = updaterApi.checkForAppUpdate({
      currentVersion: "1.2.3",
      releaseChannel: "stable",
      intent: "manual",
      autoDownload: false,
    });
    const duplicateRequest = updaterApi.checkForAppUpdate({
      currentVersion: "1.2.3",
      releaseChannel: "stable",
      intent: "manual",
      autoDownload: false,
    });
    await firstCheckStarted;

    expect(updaterMock.checkForUpdates).toHaveBeenCalledTimes(1);
    firstCheck.resolve({
      isUpdateAvailable: true,
      updateInfo: {
        version: "1.2.4",
        releaseNotes: "Bug fixes",
        releaseDate: "2026-12-29T00:00:00.000Z",
      },
    });
    updaterMock.plans.push({
      isUpdateAvailable: true,
      updateInfo: { version: "1.2.4", releaseNotes: "Bug fixes" },
    });

    await expect(firstRequest).resolves.toEqual({
      hasUpdate: true,
      readyToInstall: false,
      downloading: false,
      currentVersion: "1.2.3",
      latestVersion: "1.2.4",
      body: "Bug fixes",
      date: "2026-12-29T00:00:00.000Z",
      errorMessage: null,
    });
    await expect(duplicateRequest).resolves.toMatchObject({
      hasUpdate: true,
      readyToInstall: false,
      latestVersion: "1.2.4",
      errorMessage: null,
    });
    expect(updaterMock.checkForUpdates).toHaveBeenCalledTimes(2);

    const checkError = new Error("temporary update feed failure");
    updaterMock.plans.push(checkError);
    const errorConsole = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(
      updaterApi.checkForAppUpdate({
        currentVersion: "1.2.3",
        releaseChannel: "stable",
        intent: "manual",
        autoDownload: false,
      }),
    ).resolves.toMatchObject({
      hasUpdate: false,
      readyToInstall: false,
      latestVersion: "1.2.3",
      errorMessage: "temporary update feed failure",
    });
    expect(errorConsole).toHaveBeenCalledWith(
      "[auto-updater] Failed to check for updates:",
      checkError,
    );
    errorConsole.mockRestore();

    updaterMock.plans.push({
      isUpdateAvailable: true,
      updateInfo: { version: "1.2.5", releaseNotes: "Recovery release" },
    });
    await expect(
      updaterApi.checkForAppUpdate({
        currentVersion: "1.2.3",
        releaseChannel: "stable",
        intent: "manual",
        autoDownload: false,
      }),
    ).resolves.toEqual({
      hasUpdate: true,
      readyToInstall: false,
      downloading: false,
      currentVersion: "1.2.3",
      latestVersion: "1.2.5",
      body: "Recovery release",
      date: null,
      errorMessage: null,
    });

    const setProgressBar = vi.fn();
    const send = vi.fn();
    browserWindowMock.getAllWindows.mockReturnValue([
      { isDestroyed: () => false, setProgressBar, webContents: { send } },
    ]);
    updaterMock.downloadedVersion = "1.2.5";
    updaterMock.emit("download-progress", {
      percent: 48,
      transferred: 480,
      total: 1000,
      bytesPerSecond: 120,
    });
    expect(setProgressBar).toHaveBeenCalledWith(0.48);
    expect(send).toHaveBeenLastCalledWith("paseo:event:app-update-download-progress", {
      version: "1.2.5",
      percent: 48,
      transferred: 480,
      total: 1000,
      bytesPerSecond: 120,
    });

    updaterMock.plans.push({
      isUpdateAvailable: true,
      updateInfo: { version: "1.2.5", releaseNotes: "Recovery release" },
    });
    const install = await updaterApi.downloadAndInstallUpdate({
      currentVersion: "1.2.3",
      releaseChannel: "stable",
    });
    expect(install).toEqual({
      installed: true,
      version: "1.2.5",
      message: "Update downloaded. The app will restart shortly.",
    });
    expect(updaterMock.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(updaterMock.quitAndInstall).toHaveBeenCalledWith(false, true);
    expect(setProgressBar).toHaveBeenLastCalledWith(-1);
    expect(send).toHaveBeenLastCalledWith("paseo:event:app-update-download-progress", null);

    browserWindowMock.getAllWindows.mockReturnValue([]);
  });

  it("removes every installer listener after close, error, and timeout", async () => {
    loadUpdaterApi();

    const updater = Object.assign(new EventEmitter(), {
      quitAndInstall: vi.fn(),
    });
    const nativeUpdater = new EventEmitter();

    const pending = updaterApi.runElectronQuitAndInstall({
      platform: "darwin",
      updater,
      nativeUpdater,
      isSilent: false,
      isForceRunAfter: true,
      timeoutMs: 1_000,
    });
    expect(updater.listenerCount("error")).toBe(1);
    expect(nativeUpdater.listenerCount("error")).toBe(1);
    expect(nativeUpdater.listenerCount("update-not-available")).toBe(1);
    expect(nativeUpdater.listenerCount("before-quit-for-update")).toBe(1);

    nativeUpdater.emit("before-quit-for-update");
    await expect(pending).resolves.toEqual({ started: true });
    expect(updater.listenerCount("error")).toBe(0);
    expect(nativeUpdater.listenerCount("error")).toBe(0);
    expect(nativeUpdater.listenerCount("update-not-available")).toBe(0);
    expect(nativeUpdater.listenerCount("before-quit-for-update")).toBe(0);

    const failed = updaterApi.runElectronQuitAndInstall({
      platform: "darwin",
      updater,
      nativeUpdater,
      isSilent: false,
      isForceRunAfter: true,
      timeoutMs: 1_000,
    });
    nativeUpdater.emit("error", new Error("installer closed"));
    await expect(failed).resolves.toEqual({
      started: false,
      errorMessage: "installer closed",
    });
    expect(updater.listenerCount("error")).toBe(0);
    expect(nativeUpdater.listenerCount("error")).toBe(0);
    expect(nativeUpdater.listenerCount("update-not-available")).toBe(0);
    expect(nativeUpdater.listenerCount("before-quit-for-update")).toBe(0);

    const timedOut = updaterApi.runElectronQuitAndInstall({
      platform: "darwin",
      updater,
      nativeUpdater,
      isSilent: false,
      isForceRunAfter: true,
      timeoutMs: 1,
    });
    await expect(timedOut).resolves.toEqual({
      started: false,
      errorMessage: "Timed out waiting for the update installer to start.",
    });
    expect(updater.listenerCount("error")).toBe(0);
    expect(nativeUpdater.listenerCount("error")).toBe(0);
    expect(nativeUpdater.listenerCount("update-not-available")).toBe(0);
    expect(nativeUpdater.listenerCount("before-quit-for-update")).toBe(0);
  });
});
