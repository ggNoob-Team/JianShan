import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  app: { getPath: vi.fn(() => "/tmp/paseo-auto-updater-lane-i"), isPackaged: true },
  autoUpdater: {
    autoDownload: false,
    autoRunAppAfterInstall: false,
    autoInstallOnAppQuit: true,
    allowPrerelease: false,
    channel: "latest",
    allowDowngrade: true,
    logger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
    on: vi.fn(),
    isUserWithinRollout: undefined,
    checkForUpdates: vi.fn(),
    downloadUpdate: vi.fn(),
    quitAndInstall: vi.fn(),
  },
  log: { info: vi.fn() },
}));

vi.mock("electron", () => ({ app: mocks.app }));
vi.mock("electron-updater", () => ({ autoUpdater: mocks.autoUpdater }));
vi.mock("electron-log/main", () => ({ default: mocks.log }));

let updater: typeof import("./auto-updater.js");

beforeAll(async () => {
  updater = await import("./auto-updater.js");
});

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "paseo-auto-updater-lane-i-"));
  temporaryDirectories.push(directory);
  return directory;
}

describe("auto updater lane I behavior", () => {
  it("writes a valid staging id once and reuses it without changing the file", async () => {
    const directory = await temporaryDirectory();
    const filePath = path.join(directory, "nested", ".updaterId");
    const existingId = "123e4567-e89b-12d3-a456-426614174000";
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, `  ${existingId}\n`);

    const first = await updater.resolveStagingUserId(filePath);
    const before = await readFile(filePath, "utf8");
    const second = await updater.resolveStagingUserId(filePath);
    const after = await readFile(filePath, "utf8");

    expect(first).toBe(existingId);
    expect(second).toBe(existingId);
    expect(before).toBe(`  ${existingId}\n`);
    expect(after).toBe(before);
  });

  it("uses the AppImage no-relaunch guard only on Linux", () => {
    expect(updater.shouldInstallAppUpdateOnQuit({ platform: "linux", isAppImage: true })).toBe(
      false,
    );
    expect(updater.shouldInstallAppUpdateOnQuit({ platform: "linux", isAppImage: false })).toBe(
      true,
    );
    expect(updater.shouldInstallAppUpdateOnQuit({ platform: "darwin", isAppImage: true })).toBe(
      true,
    );
    expect(updater.shouldInstallAppUpdateOnQuit({ platform: "win32", isAppImage: true })).toBe(
      true,
    );
  });

  it("emits complete lifecycle records through the injected logger", () => {
    const logger = { info: vi.fn() };
    const lifecycle = updater.createAppUpdateLifecycleLogger(logger);

    lifecycle.checkStarted({ currentVersion: "1.0.0", releaseChannel: "stable", intent: "manual" });
    lifecycle.updateAvailable("1.1.0");
    lifecycle.downloadRequested("1.1.0");
    lifecycle.updateDownloaded("1.1.0");
    lifecycle.quitAndInstallRequested({
      targetVersion: "1.1.0",
      isSilent: false,
      isForceRunAfter: true,
    });
    lifecycle.checkCompleted({
      currentVersion: "1.0.0",
      releaseChannel: "stable",
      intent: "manual",
      targetVersion: "1.1.0",
      hasUpdate: true,
      readyToInstall: true,
      errorMessage: null,
    });

    expect(logger.info.mock.calls).toEqual([
      [
        "[auto-updater] check started",
        { currentVersion: "1.0.0", releaseChannel: "stable", intent: "manual" },
      ],
      ["[auto-updater] update available", { targetVersion: "1.1.0" }],
      ["[auto-updater] download requested", { targetVersion: "1.1.0" }],
      ["[auto-updater] update downloaded", { targetVersion: "1.1.0" }],
      [
        "[auto-updater] quitAndInstall requested",
        { targetVersion: "1.1.0", isSilent: false, isForceRunAfter: true },
      ],
      [
        "[auto-updater] check completed",
        {
          currentVersion: "1.0.0",
          releaseChannel: "stable",
          intent: "manual",
          targetVersion: "1.1.0",
          hasUpdate: true,
          readyToInstall: true,
          errorMessage: null,
        },
      ],
    ]);
  });
});
