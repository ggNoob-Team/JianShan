import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  paseoHome: "/tmp/paseo-daemon-manager-lane-i",
  runExternalCliJsonCommand: vi.fn(),
  createNodeEntrypointInvocation: vi.fn(() => ({ command: "node", args: [], env: {} })),
  logInfo: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("electron", () => ({
  app: {
    getPath: vi.fn(() => mocks.paseoHome),
    getVersion: vi.fn(() => "3.1.0"),
    isPackaged: true,
    commandLine: { hasSwitch: vi.fn(() => false) },
    setLoginItemSettings: vi.fn(),
  },
  ipcMain: { handle: vi.fn() },
  powerMonitor: { getSystemIdleTime: vi.fn(() => 0) },
}));

vi.mock("electron-log/main", () => ({
  default: {
    info: mocks.logInfo,
    error: mocks.logError,
    transports: { file: { getFile: vi.fn(() => ({ path: "/tmp/paseo-main.log" })) } },
  },
}));

vi.mock("@getpaseo/server/daemon-control", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@getpaseo/server/daemon-control")>()),
  resolvePaseoHome: () => mocks.paseoHome,
}));

vi.mock("./runtime-paths.js", () => ({
  createNodeEntrypointInvocation: mocks.createNodeEntrypointInvocation,
  resolveDaemonRunnerEntrypoint: vi.fn(() => ({ entryPath: "/tmp/daemon.js", execArgv: [] })),
}));

vi.mock("./cli/external.js", () => ({
  runExternalCliJsonCommand: mocks.runExternalCliJsonCommand,
  runExternalCliTextCommand: vi.fn(),
}));

import { syncDesktopDaemonStartAtLogin } from "./daemon-manager.js";

describe("daemon manager lane I behavior", () => {
  beforeEach(() => {
    process.env.PASEO_HOME = mocks.paseoHome;
    mocks.runExternalCliJsonCommand.mockReset();
  });

  it("does not touch CLI autostart outside packaged Windows", async () => {
    await expect(
      syncDesktopDaemonStartAtLogin(true, { isPackaged: false, platform: "win32" }),
    ).resolves.toBe(false);
    await expect(
      syncDesktopDaemonStartAtLogin(true, { isPackaged: true, platform: "linux" }),
    ).resolves.toBe(false);

    expect(mocks.runExternalCliJsonCommand).not.toHaveBeenCalled();
  });

  it("routes packaged Windows enable and disable requests through the bundled CLI", async () => {
    mocks.runExternalCliJsonCommand.mockResolvedValue({ state: "enabled" });

    await expect(
      syncDesktopDaemonStartAtLogin(true, { isPackaged: true, platform: "win32" }),
    ).resolves.toBe(true);
    await expect(
      syncDesktopDaemonStartAtLogin(false, { isPackaged: true, platform: "win32" }),
    ).resolves.toBe(true);

    expect(mocks.runExternalCliJsonCommand.mock.calls).toEqual([
      [["daemon", "autostart", "enable", "--home", mocks.paseoHome, "--json"]],
      [["daemon", "autostart", "disable", "--home", mocks.paseoHome, "--json"]],
    ]);
  });
});
