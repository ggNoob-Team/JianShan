import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface MemoryDaemonInstance {
  pid: number;
  startedAt: string;
  hostname: string;
  uid: number;
  listen: string;
  ownerEndpoint: string;
  desktopManaged: boolean;
}

const mocks = vi.hoisted(() => {
  class MemoryDaemonInstanceError extends Error {
    readonly code: string;

    constructor(code: string) {
      super(code);
      this.name = "DaemonInstanceError";
      this.code = code;
    }
  }

  const instance: MemoryDaemonInstance = {
    pid: 8123,
    startedAt: "2026-12-30T00:00:00.000Z",
    hostname: "memory-host",
    uid: 501,
    listen: "127.0.0.1:6800",
    ownerEndpoint: "/memory/paseo/owner.sock",
    desktopManaged: true,
  };
  const state = {
    currentInstance: null as MemoryDaemonInstance | null,
    startQueue: [] as Array<MemoryDaemonInstanceError | null>,
    stopError: null as Error | null,
    readError: null as Error | null,
    pidFile: null as MemoryDaemonInstance | null,
  };

  const startDaemonInstance = vi.fn(
    async (input: { onAcquired(instance: MemoryDaemonInstance): void }) => {
      const next = state.startQueue.shift() ?? null;
      if (next) throw next;
      state.currentInstance = { ...instance };
      state.pidFile = { ...instance };
      input.onAcquired(state.currentInstance);
    },
  );
  const stopDaemonInstance = vi.fn(
    async (
      _home: string,
      input: {
        instance: MemoryDaemonInstance;
        requestShutdown?: (ready: MemoryDaemonInstance) => Promise<void>;
      },
    ) => {
      if (state.stopError) throw state.stopError;
      await input.requestShutdown?.(input.instance);
      state.currentInstance = null;
      state.pidFile = null;
      return { action: "stopped", pid: input.instance.pid, forced: false, usedLifecycleRpc: true };
    },
  );

  return {
    home: "/memory/paseo-home",
    instance,
    state,
    MemoryDaemonInstanceError,
    startDaemonInstance,
    stopDaemonInstance,
    readDaemonInstance: vi.fn(async () => {
      if (state.readError) throw state.readError;
      return state.currentInstance;
    }),
    isSameDaemonInstance: vi.fn(
      (left: MemoryDaemonInstance, right: MemoryDaemonInstance) =>
        left.pid === right.pid && left.startedAt === right.startedAt,
    ),
    runExternalCliJsonCommand: vi.fn(async (args: string[]) => {
      if (args[0] === "daemon" && args[1] === "stop") return { action: "shutdown_requested" };
      if (!state.currentInstance) {
        return { localDaemon: "stopped", pid: null, startedAt: null, desktopManaged: false };
      }
      return {
        serverId: "memory-server",
        localDaemon: "running",
        pid: state.currentInstance.pid,
        startedAt: state.currentInstance.startedAt,
        listen: state.currentInstance.listen,
        ownerEndpoint: state.currentInstance.ownerEndpoint,
        hostname: state.currentInstance.hostname,
        daemonVersion: "1.2.3",
        desktopManaged: true,
      };
    }),
    logInfo: vi.fn(),
    logError: vi.fn(),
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
    transports: { file: { getFile: vi.fn(() => ({ path: "/memory/main.log" })) } },
  },
}));

vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
  readFileSync: vi.fn(() => {
    if (!mocks.state.pidFile) throw new Error("ENOENT");
    return JSON.stringify(mocks.state.pidFile);
  }),
}));

vi.mock("@getpaseo/server/daemon-files", () => ({
  resolvePaseoHome: () => mocks.home,
  readDaemonInstance: mocks.readDaemonInstance,
  isSameDaemonInstance: mocks.isSameDaemonInstance,
}));

vi.mock("@getpaseo/server/daemon-control", () => ({
  DaemonInstanceError: mocks.MemoryDaemonInstanceError,
  startDaemonInstance: mocks.startDaemonInstance,
  stopDaemonInstance: mocks.stopDaemonInstance,
}));

vi.mock("@getpaseo/server/admin", () => ({
  readAdminServerInfo: vi.fn(async () => null),
}));

vi.mock("../settings/desktop-settings-electron.js", () => ({
  getDesktopSettingsStore: () => ({
    get: async () => ({
      releaseChannel: "stable" as const,
      updates: { mode: "automatic" as const },
      notifications: { playSound: true },
      daemon: {
        manageBuiltInDaemon: true,
        keepRunningAfterQuit: false,
        startAtLogin: true,
      },
    }),
    patch: vi.fn(),
    migrateLegacyRendererSettings: vi.fn(),
  }),
}));

vi.mock("../settings/desktop-settings-commands.js", () => ({
  createDesktopSettingsCommandHandlers: vi.fn(() => ({})),
}));

vi.mock("../integrations/cli-install/index.js", () => ({
  getBundledCliShimPath: vi.fn(() => "/memory/paseo-cli"),
  getCliInstallStatus: vi.fn(),
  installCli: vi.fn(),
  uninstallCli: vi.fn(),
}));

vi.mock("./runtime-paths.js", () => ({
  createNodeEntrypointInvocation: vi.fn(() => ({ command: "node", args: [], env: {} })),
  resolveDaemonRunnerEntrypoint: vi.fn(() => ({ entryPath: "/memory/daemon.js", execArgv: [] })),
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

let manager: typeof import("./daemon-manager.js");

beforeEach(async () => {
  vi.resetModules();
  mocks.state.currentInstance = null;
  mocks.state.pidFile = null;
  mocks.state.startQueue.length = 0;
  mocks.state.stopError = null;
  mocks.state.readError = null;
  mocks.startDaemonInstance.mockClear();
  mocks.stopDaemonInstance.mockClear();
  mocks.readDaemonInstance.mockClear();
  mocks.runExternalCliJsonCommand.mockClear();
  manager = await import("./daemon-manager.js");
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("daemon manager upstream lifecycle races", () => {
  it("propagates a non-readiness startup failure and retries cleanly without leaving ownership", async () => {
    const handlers = manager.createDaemonCommandHandlers();
    const launchError = new Error("runner crashed before acquiring the lock");
    mocks.startDaemonInstance.mockRejectedValueOnce(launchError);

    await expect(handlers.start_desktop_daemon()).rejects.toBe(launchError);
    expect(mocks.state.currentInstance).toBeNull();
    expect(manager.isDesktopManagedDaemonRunningSync()).toBe(false);

    await expect(handlers.start_desktop_daemon()).resolves.toMatchObject({
      status: "running",
      pid: mocks.instance.pid,
      ownedByDesktop: true,
    });
    expect(mocks.startDaemonInstance).toHaveBeenCalledTimes(2);
  });

  it("returns a stopped status after a not-ready launch and admits a later retry", async () => {
    const handlers = manager.createDaemonCommandHandlers();
    mocks.state.startQueue.push(new mocks.MemoryDaemonInstanceError("DAEMON_NOT_READY"));

    await expect(handlers.start_desktop_daemon()).resolves.toMatchObject({
      status: "stopped",
      pid: null,
      ownedByDesktop: false,
    });
    await expect(handlers.start_desktop_daemon()).resolves.toMatchObject({
      status: "running",
      pid: mocks.instance.pid,
      ownedByDesktop: true,
    });
    expect(mocks.startDaemonInstance).toHaveBeenCalledTimes(2);
  });

  it("reports file-read failure as an errored status and recovers on the next probe", async () => {
    const handlers = manager.createDaemonCommandHandlers();
    const readError = new Error("permission denied");
    mocks.state.readError = readError;

    await expect(handlers.desktop_daemon_status()).resolves.toMatchObject({
      status: "errored",
      error: "permission denied",
      pid: null,
      ownedByDesktop: false,
    });

    mocks.state.readError = null;
    await expect(handlers.desktop_daemon_status()).resolves.toMatchObject({
      status: "stopped",
      error: null,
      pid: null,
      ownedByDesktop: false,
    });
  });

  it("does not clear ownership when stopping fails, then closes it after a retry", async () => {
    const handlers = manager.createDaemonCommandHandlers();
    await handlers.start_desktop_daemon();
    const stopError = new Error("shutdown RPC refused");
    mocks.state.stopError = stopError;

    await expect(handlers.stop_desktop_daemon({ reason: "manual_ipc" })).rejects.toBe(stopError);
    expect(mocks.state.currentInstance).toEqual(mocks.instance);
    expect(mocks.stopDaemonInstance).toHaveBeenCalledTimes(1);

    mocks.state.stopError = null;
    const stopped = await handlers.stop_desktop_daemon({ reason: "manual_ipc" });
    expect(stopped).toMatchObject({ status: "stopped", pid: null, ownedByDesktop: false });
    expect(mocks.stopDaemonInstance).toHaveBeenCalledTimes(2);
    expect(manager.isDesktopManagedDaemonRunningSync()).toBe(false);
  });

  it("treats a stale pid file or dead process as not running without touching a real process", async () => {
    const handlers = manager.createDaemonCommandHandlers();
    await handlers.start_desktop_daemon();
    mocks.state.pidFile = { ...mocks.instance };
    const processKill = vi.spyOn(process, "kill").mockImplementation(() => {
      throw new Error("ESRCH");
    });

    expect(manager.isDesktopManagedDaemonRunningSync()).toBe(false);
    expect(processKill).toHaveBeenCalledExactlyOnceWith(mocks.instance.pid, 0);
  });
});
