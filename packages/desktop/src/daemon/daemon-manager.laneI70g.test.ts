import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  paseoHome: "/tmp/paseo-daemon-lane-i-g",
  ipcMain: { handle: vi.fn() },
  settings: {
    releaseChannel: "stable",
    notifications: { playSound: true },
    daemon: { manageBuiltInDaemon: true, keepRunningAfterQuit: false, startAtLogin: true },
  },
  settingsPatch: vi.fn(),
  runExternalCliJsonCommand: vi.fn(),
}));

vi.mock("electron", () => ({
  app: {
    getPath: vi.fn(() => mocks.paseoHome),
    getVersion: vi.fn(() => "4.0.0"),
    isPackaged: true,
    commandLine: { hasSwitch: vi.fn(() => false) },
  },
  ipcMain: mocks.ipcMain,
  powerMonitor: { getSystemIdleTime: vi.fn(() => 0) },
}));

vi.mock("electron-log/main", () => ({
  default: {
    info: vi.fn(),
    error: vi.fn(),
    transports: { file: { getFile: vi.fn(() => ({ path: "/tmp/main.log" })) } },
  },
}));

vi.mock("@getpaseo/server/daemon-control", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@getpaseo/server/daemon-control")>()),
  resolvePaseoHome: () => mocks.paseoHome,
}));

vi.mock("../settings/desktop-settings-electron.js", () => ({
  getDesktopSettingsStore: () => ({
    get: async () => mocks.settings,
    patch: mocks.settingsPatch,
    migrateLegacyRendererSettings: vi.fn(),
  }),
}));

vi.mock("../features/auto-updater.js", () => ({
  checkForAppUpdate: vi.fn(),
  downloadAndInstallUpdate: vi.fn(),
  getDesktopUpdaterDiagnostics: vi.fn(() => ({ platform: "linux", currentVersion: "4.0.0" })),
}));

vi.mock("./runtime-paths.js", () => ({
  createNodeEntrypointInvocation: vi.fn(),
  resolveDaemonRunnerEntrypoint: vi.fn(() => ({ entryPath: "/tmp/daemon.js", execArgv: [] })),
}));

vi.mock("./cli/external.js", () => ({
  runExternalCliJsonCommand: mocks.runExternalCliJsonCommand,
  runExternalCliTextCommand: vi.fn(),
}));

import { registerDaemonManager } from "./daemon-manager.js";

describe("daemon manager lane I-g behavior", () => {
  beforeEach(() => {
    mocks.ipcMain.handle.mockReset();
    mocks.settingsPatch.mockReset();
    mocks.settingsPatch.mockResolvedValue(mocks.settings);
  });

  it("registers the invoke boundary and routes stable diagnostic commands", async () => {
    registerDaemonManager();

    const registration = mocks.ipcMain.handle.mock.calls[0];
    expect(registration?.[0]).toBe("paseo:invoke");
    const invokeHandler = registration?.[1];
    expect(typeof invokeHandler).toBe("function");

    await expect(
      invokeHandler?.({ sender: { id: 1 } }, "desktop_sandbox_diagnostics"),
    ).resolves.toEqual({
      enabled: true,
      reason: "Chromium default",
    });
    await expect(
      invokeHandler?.({ sender: { id: 1 } }, "desktop_get_system_idle_time"),
    ).resolves.toBe(0);
    await expect(
      invokeHandler?.({ sender: { id: 1 } }, "desktop_update_diagnostics"),
    ).resolves.toEqual({
      platform: "linux",
      currentVersion: "4.0.0",
      targetVersion: null,
      targetVersionError: null,
      shipItDirectory: null,
      state: null,
      stdout: null,
      stderr: null,
    });
  });

  it("keeps unknown commands as explicit boundary failures", async () => {
    registerDaemonManager();

    const invokeHandler = mocks.ipcMain.handle.mock.calls[0]?.[1];
    await expect(invokeHandler?.({ sender: { id: 1 } }, "missing_desktop_command")).rejects.toThrow(
      "Unknown desktop command: missing_desktop_command",
    );
  });

  it("routes settings patches and returns the settings-store result", async () => {
    const patched = {
      ...mocks.settings,
      notifications: { playSound: false },
    };
    mocks.settingsPatch.mockResolvedValue(patched);
    registerDaemonManager();

    const invokeHandler = mocks.ipcMain.handle.mock.calls[0]?.[1];
    const result = await invokeHandler?.({ sender: { id: 1 } }, "patch_desktop_settings", {
      notifications: { playSound: false },
    });

    expect(result).toEqual(patched);
    expect(mocks.settingsPatch).toHaveBeenCalledExactlyOnceWith({
      notifications: { playSound: false },
    });
    expect(mocks.runExternalCliJsonCommand).not.toHaveBeenCalled();
  });
});
