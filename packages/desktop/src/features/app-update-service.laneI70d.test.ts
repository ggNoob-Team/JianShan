import { describe, expect, it, vi } from "vitest";
import type {
  AppUpdateInstallRequest,
  AppUpdateRuntimeConfiguration,
  RuntimeUpdateCheckResult,
  RuntimeUpdateInfo,
} from "./app-update-service.js";
import { createAppUpdateService } from "./app-update-service.js";

const update: RuntimeUpdateInfo = {
  version: "2.4.0",
  releaseNotes: "Bug fixes",
  releaseDate: "2026-12-28T00:00:00.000Z",
};

class OfflineUpdateRuntime {
  public configuration: AppUpdateRuntimeConfiguration | null = null;
  public nextCheck: RuntimeUpdateCheckResult | null = null;
  public readonly downloadedVersions: string[] = [];
  public readonly installRequests: AppUpdateInstallRequest[] = [];

  public configure(input: AppUpdateRuntimeConfiguration): void {
    this.configuration = input;
  }

  public async checkForUpdates(): Promise<RuntimeUpdateCheckResult | null> {
    return this.nextCheck;
  }

  public async downloadUpdate(targetVersion: string): Promise<void> {
    this.downloadedVersions.push(targetVersion);
    const info = this.configuration?.onUpdateAvailable ? update : null;
    if (info && info.version === targetVersion) {
      this.configuration?.onUpdateDownloaded(info);
    }
  }

  public quitAndInstall(input: AppUpdateInstallRequest): { started: boolean } {
    this.installRequests.push(input);
    return { started: true };
  }
}

function createService(input: {
  packaged: boolean;
  runtime?: OfflineUpdateRuntime;
  reportCheckError?: (error: unknown) => void;
  reportInstallError?: (message: string) => void;
}) {
  const runtime = input.runtime ?? new OfflineUpdateRuntime();
  const service = createAppUpdateService({
    runtime,
    isPackaged: () => input.packaged,
    now: () => Date.parse("2026-12-28T12:00:00.000Z"),
    bucket: async () => 0,
    pacing: {
      start: async () => {},
      isAutomaticCheckDue: async () => true,
      recordAutomaticCheck: async () => {},
      isInUpdateCooldown: async () => false,
    },
    reportCheckError: input.reportCheckError,
    reportInstallError: input.reportInstallError,
  });
  return { runtime, service };
}

describe("app update service lane I behavior", () => {
  it("keeps development mode side-effect free and explains unavailable updates", async () => {
    const runtime = new OfflineUpdateRuntime();
    const { service } = createService({ packaged: false, runtime });

    const check = await service.checkForAppUpdate({
      currentVersion: "2.3.0",
      releaseChannel: "stable",
      intent: "manual",
    });
    const install = await service.downloadAndInstallUpdate({
      currentVersion: "2.3.0",
      releaseChannel: "stable",
    });
    const quitInstall = await service.installUpdateOnQuit({
      currentVersion: "2.3.0",
      releaseChannel: "stable",
      signal: new AbortController().signal,
    });

    expect(check).toEqual({
      hasUpdate: false,
      readyToInstall: false,
      downloading: false,
      currentVersion: "2.3.0",
      latestVersion: "2.3.0",
      body: null,
      date: null,
      errorMessage: null,
    });
    expect(install).toEqual({
      installed: false,
      version: "2.3.0",
      message: "Auto-update is not available in development mode.",
    });
    expect(quitInstall).toBe(false);
    expect(runtime.configuration).toBeNull();
    expect(runtime.downloadedVersions).toEqual([]);
    expect(runtime.installRequests).toEqual([]);
  });

  it("reports runtime check failures as renderer-visible error results", async () => {
    const runtime = new OfflineUpdateRuntime();
    const checkError = new Error("manifest unavailable");
    runtime.checkForUpdates = async () => {
      throw checkError;
    };
    const reportCheckError = vi.fn<(error: unknown) => void>();
    const { service } = createService({ packaged: true, runtime, reportCheckError });

    const result = await service.checkForAppUpdate({
      currentVersion: "2.3.0",
      releaseChannel: "stable",
      intent: "automatic",
    });

    expect(result).toEqual({
      hasUpdate: false,
      readyToInstall: false,
      downloading: false,
      currentVersion: "2.3.0",
      latestVersion: "2.3.0",
      body: null,
      date: null,
      errorMessage: "manifest unavailable",
    });
    expect(reportCheckError).toHaveBeenCalledExactlyOnceWith(checkError);
  });

  it("downloads, runs quit cleanup, and installs the admitted release", async () => {
    const runtime = new OfflineUpdateRuntime();
    runtime.nextCheck = { isUpdateAvailable: true, updateInfo: update };
    const { service } = createService({ packaged: true, runtime });
    const events: string[] = [];

    const result = await service.downloadAndInstallUpdate(
      { currentVersion: "2.3.0", releaseChannel: "stable" },
      async () => {
        events.push("before-quit");
      },
    );

    expect(result).toEqual({
      installed: true,
      version: "2.4.0",
      message: "Update downloaded. The app will restart shortly.",
    });
    expect(runtime.downloadedVersions).toEqual(["2.4.0"]);
    expect(events).toEqual(["before-quit"]);
    expect(runtime.installRequests).toEqual([
      {
        targetVersion: "2.4.0",
        isSilent: false,
        isForceRunAfter: true,
      },
    ]);
  });

  it("does not install a cached release after the quit deadline is aborted", async () => {
    const runtime = new OfflineUpdateRuntime();
    runtime.nextCheck = { isUpdateAvailable: true, updateInfo: update };
    const { service } = createService({ packaged: true, runtime });
    const controller = new AbortController();

    await service.checkForAppUpdate({
      currentVersion: "2.3.0",
      releaseChannel: "stable",
      intent: "manual",
    });
    await runtime.downloadUpdate(update.version);
    controller.abort();

    const installed = await service.installUpdateOnQuit({
      currentVersion: "2.3.0",
      releaseChannel: "stable",
      signal: controller.signal,
    });

    expect(installed).toBe(false);
    expect(runtime.installRequests).toEqual([]);
  });
});
