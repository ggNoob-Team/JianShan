import { beforeEach, describe, expect, it, vi } from "vitest";

interface DaemonInstanceFixture {
  pid: number;
  startedAt: string;
  hostname: string;
  uid: number;
  listen: string;
  ownerEndpoint: string;
  desktopManaged: boolean;
}

const { mocks } = vi.hoisted(() => {
  class DaemonInstanceError extends Error {
    readonly code: string;

    constructor(code: string) {
      super(code);
      this.name = "DaemonInstanceError";
      this.code = code;
    }
  }

  const instance: DaemonInstanceFixture = {
    pid: 4242,
    startedAt: "2026-12-29T00:00:00.000Z",
    hostname: "desktop-host",
    uid: 501,
    listen: "127.0.0.1:6799",
    ownerEndpoint: "/run/user/501/paseo/owner.sock",
    desktopManaged: true,
  };
  const state: {
    currentInstance: DaemonInstanceFixture | null;
    startFailures: Error[];
  } = {
    currentInstance: null,
    startFailures: [],
  };

  const startDaemonInstance = vi.fn(
    async (input: { onAcquired(instance: DaemonInstanceFixture): void }) => {
      const failure = state.startFailures.shift();
      if (failure) throw failure;
      state.currentInstance = { ...instance };
      input.onAcquired(state.currentInstance);
    },
  );
  const stopDaemonInstance = vi.fn(
    async (
      _home: string,
      input: {
        instance: DaemonInstanceFixture;
        requestShutdown?: (ready: DaemonInstanceFixture) => Promise<void>;
      },
    ) => {
      await input.requestShutdown?.(input.instance);
      state.currentInstance = null;
      return { action: "stopped", pid: input.instance.pid, forced: false, usedLifecycleRpc: true };
    },
  );
  const runExternalCliJsonCommand = vi.fn(async (args: string[]) => {
    if (args[0] === "daemon" && args[1] === "stop") {
      return { action: "shutdown_requested" };
    }
    if (state.currentInstance === null) {
      return {
        home: "/tmp/paseo-daemon-manager-upstream-ar",
        pid: null,
        startedAt: null,
        listen: null,
        hostname: null,
        localDaemon: "stopped",
        desktopManaged: false,
      };
    }
    return {
      home: "/tmp/paseo-daemon-manager-upstream-ar",
      serverId: "server-ar",
      pid: state.currentInstance.pid,
      startedAt: state.currentInstance.startedAt,
      listen: state.currentInstance.listen,
      ownerEndpoint: state.currentInstance.ownerEndpoint,
      hostname: state.currentInstance.hostname,
      localDaemon: "running",
      daemonVersion: "1.2.3",
      desktopManaged: true,
    };
  });

  return {
    mocks: {
      home: "/tmp/paseo-daemon-manager-upstream-ar",
      instance,
      state,
      DaemonInstanceError,
      startDaemonInstance,
      stopDaemonInstance,
      readDaemonInstance: vi.fn(async () => state.currentInstance),
      isSameDaemonInstance: vi.fn(
        (left: DaemonInstanceFixture, right: DaemonInstanceFixture) =>
          left.pid === right.pid && left.startedAt === right.startedAt,
      ),
      runExternalCliJsonCommand,
      settings: {
        releaseChannel: "stable" as const,
        updates: { mode: "automatic" as const },
        notifications: { playSound: true },
        daemon: {
          manageBuiltInDaemon: true,
          keepRunningAfterQuit: true,
          startAtLogin: true,
        },
      },
      logInfo: vi.fn(),
      logError: vi.fn(),
    },
  };
});

vi.mock("electron", () => ({
  app: {
    getPath: vi.fn(() => mocks.home),
    getVersion: vi.fn(() => "1.2.3"),
    isPackaged: true,
    commandLine: { hasSwitch: vi.fn(() => false) },
    setLoginItemSettings: vi.fn(),
  },
  autoUpdater: undefined,
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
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

vi.mock("@getpaseo/server/daemon-files", () => ({
  resolvePaseoHome: () => mocks.home,
  readDaemonInstance: mocks.readDaemonInstance,
  isSameDaemonInstance: mocks.isSameDaemonInstance,
}));

vi.mock("@getpaseo/server/daemon-control", () => ({
  DaemonInstanceError: mocks.DaemonInstanceError,
  startDaemonInstance: mocks.startDaemonInstance,
  stopDaemonInstance: mocks.stopDaemonInstance,
}));

vi.mock("@getpaseo/server/admin", () => ({
  readAdminServerInfo: vi.fn(async () => null),
}));

vi.mock("../settings/desktop-settings-electron.js", () => ({
  getDesktopSettingsStore: () => ({
    get: async () => mocks.settings,
    patch: vi.fn(),
    migrateLegacyRendererSettings: vi.fn(),
  }),
}));

vi.mock("../settings/desktop-settings-commands.js", () => ({
  createDesktopSettingsCommandHandlers: vi.fn(() => ({})),
}));

vi.mock("../integrations/cli-install/index.js", () => ({
  getBundledCliShimPath: vi.fn(() => "/tmp/paseo-cli"),
  getCliInstallStatus: vi.fn(),
  installCli: vi.fn(),
  uninstallCli: vi.fn(),
}));

vi.mock("./runtime-paths.js", () => ({
  createNodeEntrypointInvocation: vi.fn(() => ({ command: "node", args: [], env: {} })),
  resolveDaemonRunnerEntrypoint: vi.fn(() => ({ entryPath: "/tmp/daemon.js", execArgv: [] })),
}));

vi.mock("./cli/external.js", () => ({
  ExternalCliCommandError: class ExternalCliCommandError extends Error {
    readonly code: string;

    constructor(message: string, details: { code: string }) {
      super(message);
      this.code = details.code;
    }
  },
  runExternalCliJsonCommand: mocks.runExternalCliJsonCommand,
  runExternalCliTextCommand: vi.fn(),
}));

import {
  createDaemonCommandHandlers,
  isDesktopManagedDaemonRunningSync,
  stopDesktopDaemon,
} from "./daemon-manager.js";

describe("daemon manager upstream lifecycle state", () => {
  beforeEach(() => {
    mocks.state.currentInstance = null;
    mocks.state.startFailures.length = 0;
    mocks.startDaemonInstance.mockClear();
    mocks.stopDaemonInstance.mockClear();
    mocks.readDaemonInstance.mockClear();
    mocks.runExternalCliJsonCommand.mockClear();
    mocks.logInfo.mockClear();
    mocks.logError.mockClear();
  });

  it("is reentrant after startup: a second start returns the running daemon without spawning again", async () => {
    const handlers = createDaemonCommandHandlers();

    const first = await handlers.start_desktop_daemon();
    const second = await handlers.start_desktop_daemon();

    expect(first).toEqual({
      serverId: "server-ar",
      status: "running",
      listen: "127.0.0.1:6799",
      ownerEndpoint: "/run/user/501/paseo/owner.sock",
      hostname: "desktop-host",
      pid: 4242,
      home: mocks.home,
      version: "1.2.3",
      desktopManaged: true,
      ownedByDesktop: true,
      startedAt: mocks.instance.startedAt,
      adminUrl: null,
      error: null,
    });
    expect(second).toEqual(first);
    expect(mocks.startDaemonInstance).toHaveBeenCalledTimes(1);
  });

  it("returns stopped after a not-ready launch and retries startup successfully", async () => {
    mocks.state.startFailures.push(new mocks.DaemonInstanceError("DAEMON_NOT_READY"));
    const handlers = createDaemonCommandHandlers();

    await expect(handlers.start_desktop_daemon()).resolves.toMatchObject({
      status: "stopped",
      pid: null,
      ownedByDesktop: false,
    });
    await expect(handlers.start_desktop_daemon()).resolves.toMatchObject({
      status: "running",
      pid: 4242,
      ownedByDesktop: true,
    });

    expect(mocks.startDaemonInstance).toHaveBeenCalledTimes(2);
  });

  it("clears the desktop-owned launch after an explicit stop and closes the daemon through its owner", async () => {
    const handlers = createDaemonCommandHandlers();
    await handlers.start_desktop_daemon();

    const stopped = await handlers.stop_desktop_daemon({ reason: "manual_ipc" });

    expect(stopped).toMatchObject({
      status: "stopped",
      pid: null,
      ownedByDesktop: false,
    });
    expect(mocks.stopDaemonInstance).toHaveBeenCalledTimes(1);
    expect(mocks.runExternalCliJsonCommand).toHaveBeenCalledWith([
      "daemon",
      "stop",
      "--host",
      mocks.instance.ownerEndpoint,
      "--json",
    ]);
    expect(isDesktopManagedDaemonRunningSync()).toBe(false);
  });

  it("rejects a stale confirmed stop when the daemon changes before the close request", async () => {
    const handlers = createDaemonCommandHandlers();
    await handlers.start_desktop_daemon();
    const original = { ...mocks.instance };
    mocks.state.currentInstance = {
      ...mocks.instance,
      pid: 5252,
      startedAt: "2026-12-29T00:01:00.000Z",
    };

    await expect(
      stopDesktopDaemon("manual_ipc", { pid: original.pid, startedAt: original.startedAt }),
    ).rejects.toThrow(
      "Daemon changed since confirmation; inspect its current home and PID before stopping it.",
    );
    expect(mocks.stopDaemonInstance).not.toHaveBeenCalled();
  });
});
