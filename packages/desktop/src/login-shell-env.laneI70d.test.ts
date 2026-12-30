import { describe, expect, it, vi } from "vitest";

vi.mock("electron-log/main", () => ({ default: { info: vi.fn(), warn: vi.fn() } }));
import { inheritLoginShellEnv } from "./login-shell-env.js";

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

describe("login shell environment lane I behavior", () => {
  it("keeps the inherited environment on Windows without spawning a shell", () => {
    const env: NodeJS.ProcessEnv = {
      PATH: "C:\\Windows\\System32",
      ELECTRON_RUN_AS_NODE: "1",
    };
    const logger = new LaneLogger();

    inheritLoginShellEnv({ env, logger, platform: "win32", now: () => 1000 });

    expect(env).toEqual({
      PATH: "C:\\Windows\\System32",
      ELECTRON_RUN_AS_NODE: "1",
    });
    expect(logger.infos).toEqual([]);
    expect(logger.warnings).toEqual([
      {
        message: "[login-shell-env] failed; keeping inherited env",
        fields: {
          reason: "win32",
          durationMs: 0,
          timeoutMs: 30000,
          error: "login shell env is not resolved on Windows",
          errorCode: null,
          stderr: undefined,
          beforePath: "C:\\Windows\\System32",
          afterPath: "C:\\Windows\\System32",
          pathChanged: false,
        },
      },
    ]);
  });
});
