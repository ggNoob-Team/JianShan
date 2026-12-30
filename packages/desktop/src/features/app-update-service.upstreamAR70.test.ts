import { describe, expect, it, vi } from "vitest";
import { createAppUpdateService } from "./app-update-service.js";
import type {
  AppUpdateDownloadProgress,
  AppUpdateInstallRequest,
  AppUpdateRuntime,
  AppUpdateRuntimeConfiguration,
  RuntimeDownloadProgressInfo,
  RuntimeUpdateCheckResult,
  RuntimeUpdateInfo,
} from "./app-update-service.js";

interface DownloadPlan {
  kind: "complete";
  info: RuntimeUpdateInfo;
}

interface DeferredDownload {
  kind: "deferred";
  promise: Promise<void>;
  resolve(): void;
  reject(error: Error): void;
}

type DownloadInput = DownloadPlan | DeferredDownload | Error;

class MemoryUpdateRuntime implements AppUpdateRuntime {
  configuration: AppUpdateRuntimeConfiguration | null = null;
  nextChecks: Array<RuntimeUpdateCheckResult | null | Error> = [];
  downloadPlans: DownloadInput[] = [];
  downloadedVersions: string[] = [];
  requestedDownloadVersions: string[] = [];
  installRequests: AppUpdateInstallRequest[] = [];
  activeDownload = false;
  configureCalls = 0;
  private nextInstallResult: { started: boolean; errorMessage?: string } = { started: true };

  configure(input: AppUpdateRuntimeConfiguration): void {
    this.configuration = input;
    this.configureCalls += 1;
  }

  setAutoDownload(_enabled: boolean): void {}

  async checkForUpdates(): Promise<RuntimeUpdateCheckResult | null> {
    const result = this.nextChecks.shift() ?? null;
    if (result instanceof Error) throw result;
    return result;
  }

  async downloadUpdate(targetVersion: string): Promise<void> {
    this.requestedDownloadVersions.push(targetVersion);
    this.activeDownload = true;
    const plan = this.downloadPlans.shift() ?? {
      kind: "complete",
      info: { version: targetVersion },
    };
    if (plan instanceof Error) {
      this.activeDownload = false;
      throw plan;
    }
    if (plan.kind === "deferred") {
      try {
        await plan.promise;
      } finally {
        this.activeDownload = false;
      }
      return;
    }
    this.finishDownload(plan.info);
  }

  quitAndInstall(input: AppUpdateInstallRequest): { started: boolean; errorMessage?: string } {
    this.installRequests.push(input);
    return this.nextInstallResult;
  }

  queueCheck(result: RuntimeUpdateCheckResult | null | Error): void {
    this.nextChecks.push(result);
  }

  queueDownload(info: RuntimeUpdateInfo): void {
    this.downloadPlans.push({ kind: "complete", info });
  }

  queueDownloadFailure(error: Error): void {
    this.downloadPlans.push(error);
  }

  beginDownload(): DeferredDownload {
    let resolvePromise!: () => void;
    let rejectPromise!: (error: Error) => void;
    const promise = new Promise<void>((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    });
    const download: DeferredDownload = {
      kind: "deferred",
      promise,
      resolve: resolvePromise,
      reject: rejectPromise,
    };
    this.downloadPlans.push(download);
    return download;
  }

  finishDownload(info: RuntimeUpdateInfo): void {
    this.activeDownload = false;
    this.downloadedVersions.push(info.version);
    this.configuration?.onUpdateDownloaded(info);
  }

  emitDownloadProgress(progress: RuntimeDownloadProgressInfo): void {
    this.configuration?.onDownloadProgress(progress);
  }

  setInstallResult(result: { started: boolean; errorMessage?: string }): void {
    this.nextInstallResult = result;
  }
}

const currentVersion = "2.3.0";
const oldUpdate: RuntimeUpdateInfo = {
  version: "2.4.0",
  releaseDate: "2026-12-28T00:00:00.000Z",
};
const newerUpdate: RuntimeUpdateInfo = {
  version: "2.4.1",
  releaseDate: "2026-12-29T00:00:00.000Z",
};

function createService(
  runtime: MemoryUpdateRuntime,
  input?: {
    onDownloadProgress?: (progress: AppUpdateDownloadProgress | null) => void;
    reportInstallError?: (message: string) => void;
  },
) {
  return createAppUpdateService({
    runtime,
    isPackaged: () => true,
    now: () => Date.parse("2026-12-29T12:00:00.000Z"),
    bucket: async () => 0,
    pacing: {
      start: async () => undefined,
      isAutomaticCheckDue: async () => true,
      recordAutomaticCheck: async () => undefined,
      isInUpdateCooldown: async () => false,
    },
    onDownloadProgress: input?.onDownloadProgress,
    reportInstallError: input?.reportInstallError,
  });
}

describe("AppUpdateService upstream conflict and recovery behavior", () => {
  it("keeps the newer manifest authoritative when an older download finishes late", async () => {
    const runtime = new MemoryUpdateRuntime();
    const service = createService(runtime);
    runtime.queueCheck({ isUpdateAvailable: true, updateInfo: oldUpdate });

    await expect(
      service.checkForAppUpdate({
        currentVersion,
        releaseChannel: "stable",
        intent: "manual",
        autoDownload: false,
      }),
    ).resolves.toMatchObject({ latestVersion: "2.4.0", readyToInstall: false });

    runtime.queueCheck({ isUpdateAvailable: true, updateInfo: newerUpdate });
    const newerCheck = await service.checkForAppUpdate({
      currentVersion,
      releaseChannel: "stable",
      intent: "manual",
      autoDownload: false,
    });
    expect(newerCheck).toMatchObject({ latestVersion: "2.4.1", readyToInstall: false });

    runtime.finishDownload(oldUpdate);
    runtime.queueCheck({ isUpdateAvailable: true, updateInfo: newerUpdate });
    await expect(
      service.checkForAppUpdate({
        currentVersion,
        releaseChannel: "stable",
        intent: "manual",
        autoDownload: false,
      }),
    ).resolves.toMatchObject({ latestVersion: "2.4.1", readyToInstall: false });

    runtime.queueCheck({ isUpdateAvailable: true, updateInfo: newerUpdate });
    runtime.queueDownload(newerUpdate);
    const installed = await service.downloadAndInstallUpdate({
      currentVersion,
      releaseChannel: "stable",
    });

    expect(installed).toEqual({
      installed: true,
      version: "2.4.1",
      message: "Update downloaded. The app will restart shortly.",
    });
    expect(runtime.requestedDownloadVersions).toEqual(["2.4.1"]);
    expect(runtime.downloadedVersions).toEqual(["2.4.0", "2.4.1"]);
    expect(runtime.installRequests).toEqual([
      { targetVersion: "2.4.1", isSilent: false, isForceRunAfter: true },
    ]);
  });

  it("recovers after before-quit cleanup fails and releases the failed download state", async () => {
    const runtime = new MemoryUpdateRuntime();
    const progress: Array<AppUpdateDownloadProgress | null> = [];
    const reportInstallError = vi.fn<(message: string) => void>();
    const service = createService(runtime, {
      onDownloadProgress: (value) => progress.push(value),
      reportInstallError,
    });
    runtime.queueCheck({ isUpdateAvailable: true, updateInfo: oldUpdate });
    const cleanupFailure = new Error("daemon did not stop");
    const failed = await service.downloadAndInstallUpdate(
      { currentVersion, releaseChannel: "stable" },
      async () => {
        throw cleanupFailure;
      },
    );

    expect(failed).toEqual({
      installed: false,
      version: currentVersion,
      message: "Update failed: daemon did not stop",
      errorMessage: "daemon did not stop",
    });
    expect(runtime.installRequests).toEqual([]);
    expect(runtime.activeDownload).toBe(false);
    expect(reportInstallError).toHaveBeenCalledExactlyOnceWith("daemon did not stop");
    expect(progress[progress.length - 1]).toBeNull();

    runtime.queueCheck({ isUpdateAvailable: true, updateInfo: oldUpdate });
    const recovered = await service.downloadAndInstallUpdate(
      { currentVersion, releaseChannel: "stable" },
      async () => undefined,
    );

    expect(recovered.installed).toBe(true);
    expect(runtime.installRequests).toEqual([
      { targetVersion: "2.4.0", isSilent: false, isForceRunAfter: true },
    ]);
  });

  it("cleans the active download boundary after a runtime error and keeps the service retryable", async () => {
    const runtime = new MemoryUpdateRuntime();
    const progress: Array<AppUpdateDownloadProgress | null> = [];
    const service = createService(runtime, {
      onDownloadProgress: (value) => progress.push(value),
    });
    runtime.queueCheck({ isUpdateAvailable: true, updateInfo: oldUpdate });
    await service.checkForAppUpdate({
      currentVersion,
      releaseChannel: "stable",
      intent: "manual",
      autoDownload: false,
    });

    runtime.queueCheck({ isUpdateAvailable: true, updateInfo: oldUpdate });
    const activeDownload = runtime.beginDownload();
    const pendingInstall = service.downloadAndInstallUpdate({
      currentVersion,
      releaseChannel: "stable",
    });
    await Promise.resolve();
    runtime.emitDownloadProgress({
      percent: 31,
      transferred: 31,
      total: 100,
      bytesPerSecond: 10,
    });
    activeDownload.reject(new Error("checksum mismatch"));

    await expect(pendingInstall).resolves.toMatchObject({
      installed: false,
      errorMessage: "checksum mismatch",
    });
    expect(runtime.activeDownload).toBe(false);
    expect(progress).toContainEqual({
      version: "2.4.0",
      percent: 31,
      transferred: 31,
      total: 100,
      bytesPerSecond: 10,
    });
    expect(progress[progress.length - 1]).toBeNull();

    runtime.queueCheck({ isUpdateAvailable: true, updateInfo: oldUpdate });
    runtime.queueDownload(oldUpdate);
    const retry = await service.downloadAndInstallUpdate({
      currentVersion,
      releaseChannel: "stable",
    });

    expect(retry.installed).toBe(true);
    expect(runtime.installRequests).toHaveLength(1);
    expect(runtime.installRequests[0]).toEqual({
      targetVersion: "2.4.0",
      isSilent: false,
      isForceRunAfter: true,
    });
  });
});
