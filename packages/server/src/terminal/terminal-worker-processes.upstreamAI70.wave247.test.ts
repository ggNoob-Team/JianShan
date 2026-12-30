import { ChildProcess } from "node:child_process";
import { beforeEach, describe, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({
  spawnProcess: vi.fn(),
  execCommand: vi.fn(),
  setProcessSpawnBackend: vi.fn(),
  invalidateExecutableCache: vi.fn(),
  readFile: vi.fn(),
  createSystemManagedProcessTable: vi.fn(),
}));

vi.mock("@getpaseo/plugin/server", () => ({
  spawnProcess: boundary.spawnProcess,
  execCommand: boundary.execCommand,
}));
vi.mock("@getpaseo/plugin/internal/process-backend", () => ({
  setProcessSpawnBackend: boundary.setProcessSpawnBackend,
}));
vi.mock("../executable-resolution/cache.js", () => ({
  invalidateExecutableCache: boundary.invalidateExecutableCache,
  isExecutableLaunchFailure: (error: unknown) =>
    typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT",
}));
vi.mock("../server/paseo-env.js", () => ({
  createExternalCommandProcessEnv: () => ({ ENV_KIND: "external" }),
  createPaseoInternalEnv: () => ({ ENV_KIND: "internal" }),
  stripAppImageRuntimeEnv: (env: NodeJS.ProcessEnv) => env,
  stripLinuxDesktopRuntimeEnv: (env: NodeJS.ProcessEnv) => env,
}));
vi.mock("node:fs/promises", () => ({ readFile: boundary.readFile }));
vi.mock("../server/managed-processes/managed-processes.js", () => ({
  createSystemManagedProcessTable: boundary.createSystemManagedProcessTable,
}));

const { execCommand, spawnProcess, waitForSpawnedPid } = await import("../utils/spawn.js");
const { collectDescendants, createTerminalWorkerProcessInspector } =
  await import("./terminal-worker-processes.js");

beforeEach(() => {
  vi.clearAllMocks();
  boundary.execCommand.mockResolvedValue({ stdout: "out", stderr: "err" });
  boundary.createSystemManagedProcessTable.mockReturnValue({
    inspect: async () => ({ pid: 1, startedAt: "start", commandLine: "test" }),
  });
});

describe("spawn and terminal worker processes upstream AI70 Wave247", () => {
  it("constructs spawn parameters, forwards cancellation, and invalidates failed executables", () => {
    const child = new ChildProcess();
    boundary.spawnProcess.mockReturnValue(child);
    const controller = new AbortController();
    const result = spawnProcess("git", ["status"], {
      cwd: "/repo",
      envMode: "internal",
      envOverlay: { EXTRA: "yes" },
      signal: controller.signal,
    });

    expect(result).toBe(child);
    expect(boundary.spawnProcess).toHaveBeenCalledWith("git", ["status"], {
      cwd: "/repo",
      envMode: "internal",
      env: { ENV_KIND: "internal" },
      signal: controller.signal,
    });
    const failure = Object.assign(new Error("missing"), { code: "ENOENT" });
    child.emit("error", failure);
    expect(boundary.invalidateExecutableCache).toHaveBeenCalledWith("git");
    controller.abort();
  });

  it("waits for a spawned pid and removes listeners when the child fails first", async () => {
    const immediate = new ChildProcess();
    Object.defineProperty(immediate, "pid", { value: 712, configurable: true });
    await expect(waitForSpawnedPid(immediate)).resolves.toBe(712);

    const failed = new ChildProcess();
    const waiting = waitForSpawnedPid(failed);
    failed.emit("error", new Error("spawn refused"));
    await expect(waiting).resolves.toBeNull();
    expect(failed.listenerCount("spawn")).toBe(0);
    expect(failed.listenerCount("error")).toBe(0);
    expect(failed.listenerCount("exit")).toBe(0);
    expect(failed.listenerCount("close")).toBe(0);
  });

  it("forwards exec environment, cancellation options, output, and executable failures", async () => {
    const controller = new AbortController();
    await expect(
      execCommand("git", ["diff"], {
        cwd: "/repo",
        envMode: "external",
        envOverlay: { TERM: "xterm" },
        signal: controller.signal,
        timeout: 250,
        maxBuffer: 4096,
      }),
    ).resolves.toEqual({ stdout: "out", stderr: "err" });
    expect(boundary.execCommand).toHaveBeenCalledWith("git", ["diff"], {
      cwd: "/repo",
      env: { ENV_KIND: "external" },
      encoding: "utf8",
      signal: controller.signal,
      killSignal: undefined,
      timeout: 250,
      maxBuffer: 4096,
      shell: undefined,
    });

    const failure = Object.assign(new Error("missing git"), { code: "ENOENT" });
    boundary.execCommand.mockRejectedValueOnce(failure);
    await expect(execCommand("git", ["status"])).rejects.toBe(failure);
    expect(boundary.invalidateExecutableCache).toHaveBeenCalledWith("git");
  });

  it("parses an in-memory POSIX process table and walks descendants without reading the host", async () => {
    const commandRunner = {
      exec: vi.fn(async () => ({
        stdout:
          " 10  1  10 Mon Jan  1 00:00:00 2027\n" +
          " 11 10  10 Mon Jan  1 00:00:01 2027\n" +
          " 12 11  12 Mon Jan  1 00:00:02 2027\n",
        stderr: "",
      })),
    };
    boundary.readFile.mockResolvedValue("A=1\0B=2\0");
    const inspector = createTerminalWorkerProcessInspector({
      platform: "linux",
      commandRunner,
    });

    await expect(inspector.listProcesses()).resolves.toEqual([
      { pid: 10, ppid: 1, sessionId: 10, startedAt: "Mon Jan  1 00:00:00 2027" },
      { pid: 11, ppid: 10, sessionId: 10, startedAt: "Mon Jan  1 00:00:01 2027" },
      { pid: 12, ppid: 11, sessionId: 12, startedAt: "Mon Jan  1 00:00:02 2027" },
    ]);
    await expect(inspector.readEnvironment(10)).resolves.toEqual(["A=1", "B=2"]);
    expect(inspector.reportsSessions).toBe(true);
    expect(inspector.reportsBirthTimes).toBe(true);

    const descendants = collectDescendants(
      [
        { pid: 10, ppid: 1, sessionId: 10, startedAt: "a" },
        { pid: 11, ppid: 10, sessionId: 10, startedAt: "b" },
        { pid: 12, ppid: 11, sessionId: 12, startedAt: "c" },
        { pid: 13, ppid: 12, sessionId: 10, startedAt: "d" },
      ],
      10,
    );
    expect(descendants.map((entry) => entry.pid)).toEqual([11, 13, 12]);
  });

  it("uses the Windows no-process path and rejects unsupported environment inspection", async () => {
    const inspector = createTerminalWorkerProcessInspector({
      platform: "win32",
      commandRunner: { exec: vi.fn() },
    });
    await expect(inspector.listProcesses()).resolves.toEqual([]);
    expect(inspector.reportsSessions).toBe(false);
    expect(inspector.reportsBirthTimes).toBe(false);
    await expect(inspector.readEnvironment(42)).rejects.toThrow(
      "reading a process environment is not supported on win32",
    );
  });
});
