import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron-log/main", () => ({ default: { info: vi.fn(), warn: vi.fn() } }));

const mocks = vi.hoisted(() => ({
  spawnSync: vi.fn(),
  userInfo: vi.fn(() => ({
    uid: 1000,
    gid: 1000,
    username: "paseo",
    homedir: "/home/paseo",
    shell: "/bin/bash",
  })),
  randomUUID: vi.fn(() => "01234567-89ab-4cde-8fab-0123456789ab"),
}));

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawnSync: mocks.spawnSync,
}));

vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:os")>()),
  userInfo: mocks.userInfo,
}));

vi.mock("node:crypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:crypto")>()),
  randomUUID: mocks.randomUUID,
}));

class LaneLogger {
  public readonly infos: Array<{ message: string; fields: Record<string, unknown> }> = [];
  public readonly warnings: Array<{ message: string; fields: Record<string, unknown> }> = [];

  public info(message: string, fields: Record<string, unknown>): void {
    this.infos.push({ message, fields });
  }

  public warn(message: string, fields: Record<string, unknown>): void {
    this.warnings.push({ message, fields });
  }
}

let inheritLoginShellEnv: typeof import("./login-shell-env.js").inheritLoginShellEnv;

beforeAll(async () => {
  ({ inheritLoginShellEnv } = await import("./login-shell-env.js"));
});

describe("POSIX login shell environment lane I behavior", () => {
  beforeEach(() => {
    mocks.spawnSync.mockReset();
    mocks.spawnSync.mockReturnValue({
      pid: 1,
      output: [null, "0123456789ab{}0123456789ab", ""],
      stdout: "0123456789ab{}0123456789ab",
      stderr: "",
      status: 0,
      signal: null,
    });
  });

  it("uses the user shell fallback, applies its environment, and cleans up Electron state", () => {
    const env: NodeJS.ProcessEnv = {
      PATH: "/usr/bin",
      ELECTRON_RUN_AS_NODE: "old-run-as-node",
      ELECTRON_NO_ATTACH_CONSOLE: "old-no-attach",
      XDG_RUNTIME_DIR: "/tmp/old-runtime",
      PASEO_NODE_ENV: "desktop",
      PASEO_DESKTOP_MANAGED: "true",
      PASEO_SUPERVISED: "true",
    };
    const shellEnv = {
      PATH: "/login/bin:/usr/bin",
      SHELL: "/bin/bash",
      ELECTRON_RUN_AS_NODE: "1",
      ELECTRON_NO_ATTACH_CONSOLE: "1",
      XDG_RUNTIME_DIR: "/tmp/shell-runtime",
    };
    const marker = "0123456789ab";
    const stdout = `${marker}${JSON.stringify(shellEnv)}${marker}`;
    mocks.spawnSync.mockReturnValue({
      pid: 1,
      output: [null, stdout, ""],
      stdout,
      stderr: "",
      status: 0,
      signal: null,
    });
    const logger = new LaneLogger();

    inheritLoginShellEnv({
      env,
      logger,
      platform: "linux",
      now: () => 1000,
    });

    const call = mocks.spawnSync.mock.calls[0];
    expect(call?.[0]).toBe("/bin/bash");
    expect(call?.[1]?.slice(0, 3)).toEqual(["-i", "-l", "-c"]);
    expect(call?.[2]?.env).toMatchObject({
      ELECTRON_RUN_AS_NODE: "1",
      ELECTRON_NO_ATTACH_CONSOLE: "1",
    });
    expect(call?.[2]?.env).not.toHaveProperty("PASEO_NODE_ENV");
    expect(call?.[2]?.env).not.toHaveProperty("PASEO_DESKTOP_MANAGED");
    expect(call?.[2]?.env).not.toHaveProperty("PASEO_SUPERVISED");
    expect(env.PATH).toBe("/login/bin:/usr/bin");
    expect(env.SHELL).toBe("/bin/bash");
    expect(env.ELECTRON_RUN_AS_NODE).toBe("old-run-as-node");
    expect(env.ELECTRON_NO_ATTACH_CONSOLE).toBe("old-no-attach");
    expect(env.XDG_RUNTIME_DIR).toBe("/tmp/old-runtime");
    expect(logger.warnings).toEqual([]);
    expect(logger.infos.map((entry) => entry.message)).toEqual([
      "[login-shell-env] start",
      "[login-shell-env] attempt applied",
      "[login-shell-env] applied",
    ]);
  });
});
