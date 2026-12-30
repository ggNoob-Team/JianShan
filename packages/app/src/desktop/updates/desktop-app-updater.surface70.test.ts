import { describe, expect, it } from "vitest";
import { createDesktopAppUpdater, type DesktopAppUpdaterErrorReport } from "./desktop-app-updater";
import {
  buildFakeCheckResult,
  buildFakeInstallResult,
  createFakeDesktopAppUpdaterPort,
  type FakeDesktopAppUpdaterPort,
} from "./test-utils/fake-desktop-app-updater-port";

function createUpdater(overrides: { port?: FakeDesktopAppUpdaterPort; now?: () => number } = {}) {
  const port = overrides.port ?? createFakeDesktopAppUpdaterPort();
  const reports: DesktopAppUpdaterErrorReport[] = [];
  const updater = createDesktopAppUpdater({
    port,
    now: overrides.now ?? (() => 1_700_000_000_000),
    reportInstallError: (report) => reports.push(report),
  });
  return { updater, port, reports };
}

describe("desktop app updater state recovery", () => {
  it("returns null without changing state when no check options are supplied", async () => {
    const { updater, port } = createUpdater();

    expect(await updater.checkForUpdates()).toBeNull();
    expect(updater.getSnapshot()).toEqual({
      status: "idle",
      availableUpdate: null,
      downloadProgress: null,
      errorMessage: null,
      installMessage: null,
      lastCheckedAt: null,
      isChecking: false,
      isInstalling: false,
    });
    expect(port.recordedChecks).toEqual([]);
  });

  it("ignores a stale check result after a newer check has committed", async () => {
    const { updater, port } = createUpdater({ now: () => 42 });
    const first = port.deferNextCheck();
    const firstRequest = updater.checkForUpdates({
      releaseChannel: "stable",
      intent: "automatic",
      silent: true,
    });
    const second = port.deferNextCheck();
    const secondRequest = updater.checkForUpdates({ releaseChannel: "stable" });

    second.resolve(
      buildFakeCheckResult({ hasUpdate: true, readyToInstall: true, latestVersion: "2.0.0" }),
    );
    await secondRequest;
    first.resolve(buildFakeCheckResult({ hasUpdate: false, readyToInstall: false }));
    await firstRequest;

    expect(updater.getSnapshot()).toMatchObject({
      status: "available",
      availableUpdate: { latestVersion: "2.0.0" },
      lastCheckedAt: 42,
    });
    expect(port.recordedChecks).toEqual([
      { releaseChannel: "stable", intent: "automatic" },
      { releaseChannel: "stable", intent: "manual" },
    ]);
  });

  it("does not start a second silent check while a check is already in flight", async () => {
    const { updater, port } = createUpdater();
    const deferred = port.deferNextCheck();
    const pending = updater.checkForUpdates({ releaseChannel: "stable" });

    expect(
      await updater.checkForUpdates({
        releaseChannel: "stable",
        intent: "automatic",
        silent: true,
      }),
    ).toBeNull();
    expect(port.recordedChecks).toEqual([{ releaseChannel: "stable", intent: "manual" }]);

    deferred.resolve(buildFakeCheckResult());
    await pending;
  });

  it("keeps the current visible status when a silent result reports an error without an update", async () => {
    const { updater, port } = createUpdater();
    port.nextCheckResult(buildFakeCheckResult({ hasUpdate: true, readyToInstall: true }));
    await updater.checkForUpdates({ releaseChannel: "stable" });
    port.nextCheckResult(
      buildFakeCheckResult({
        errorMessage: "feed unavailable",
        hasUpdate: false,
        readyToInstall: false,
      }),
    );

    const result = await updater.checkForUpdates({
      releaseChannel: "stable",
      intent: "automatic",
      silent: true,
    });

    expect(result).toEqual(
      buildFakeCheckResult({
        errorMessage: "feed unavailable",
        hasUpdate: false,
        readyToInstall: false,
      }),
    );
    expect(updater.getSnapshot()).toMatchObject({
      status: "available",
      errorMessage: null,
      availableUpdate: { readyToInstall: true },
    });
  });

  it("transitions through installing and commits a successful install result", async () => {
    const { updater, port } = createUpdater({ now: () => 99 });
    port.nextInstallResult(
      buildFakeInstallResult({ installed: true, version: "2.1.0", message: "Restarting" }),
    );

    const installing = updater.installUpdate({ releaseChannel: "stable" });
    expect(updater.getSnapshot()).toMatchObject({
      status: "installing",
      isInstalling: true,
      errorMessage: null,
    });

    await expect(installing).resolves.toEqual(
      buildFakeInstallResult({ installed: true, version: "2.1.0", message: "Restarting" }),
    );
    expect(updater.getSnapshot()).toMatchObject({
      status: "installed",
      availableUpdate: null,
      installMessage: "Restarting",
      lastCheckedAt: 99,
      isInstalling: false,
    });
    expect(port.recordedInstalls).toEqual([{ releaseChannel: "stable" }]);
  });

  it("surfaces an install failure and reports its diagnostic context", async () => {
    const { updater, port, reports } = createUpdater();
    const failure = new Error("installer exited 1");
    port.failNextInstall(failure);

    await expect(updater.installUpdate({ releaseChannel: "stable" })).resolves.toBeNull();

    expect(updater.getSnapshot()).toMatchObject({
      status: "error",
      errorMessage: "installer exited 1",
      isInstalling: false,
    });
    expect(reports).toEqual([
      {
        error: failure,
        message: "Unable to install the desktop app update.",
        logLabel: "[DesktopUpdater] Failed to install app update",
      },
    ]);
  });

  it("notifies subscribers for each committed state and stops after unsubscribe", async () => {
    const { updater, port } = createUpdater();
    let notifications = 0;
    const unsubscribe = updater.subscribe(() => {
      notifications += 1;
    });
    port.nextCheckResult(buildFakeCheckResult());

    await updater.checkForUpdates({ releaseChannel: "stable" });
    expect(notifications).toBe(2);

    unsubscribe();
    port.nextCheckResult(buildFakeCheckResult({ hasUpdate: true }));
    await updater.checkForUpdates({ releaseChannel: "stable" });
    expect(notifications).toBe(2);
  });
});
