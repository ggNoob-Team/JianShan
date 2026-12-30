import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import {
  ExternalCliCommandError,
  runExternalCliJsonCommand,
  runExternalCliTextCommand,
} from "./external.js";

class MemoryChild extends EventEmitter {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly kill = vi.fn((_signal: NodeJS.Signals) => true);
}

const mocks = vi.hoisted(() => ({
  createNodeEntrypointInvocation: vi.fn(() => ({
    command: "node",
    args: ["runner.js", "node-script", "cli.js"],
    env: { PASEO_NODE_ENV: "production" },
  })),
  resolveExternalCliEntrypoint: vi.fn(() => ({ entryPath: "cli.js", execArgv: [] })),
  spawnProcess: vi.fn(),
}));

vi.mock("@getpaseo/server/process", () => ({
  spawnProcess: mocks.spawnProcess,
}));

vi.mock("electron-log/main", () => ({
  default: { warn: vi.fn() },
}));

vi.mock("../runtime-paths.js", () => ({
  createNodeEntrypointInvocation: mocks.createNodeEntrypointInvocation,
}));

vi.mock("./entrypoints.js", () => ({
  resolveExternalCliEntrypoint: mocks.resolveExternalCliEntrypoint,
}));

vi.mock("../../integrations/cli-install/index.js", () => ({
  getBundledCliShimPath: () => "/app/bin/paseo",
}));

function createChild(): MemoryChild {
  const child = new MemoryChild();
  mocks.spawnProcess.mockReturnValueOnce(child);
  return child;
}

describe("external CLI upstream adapter failures", () => {
  it("maps structured JSON stderr into ExternalCliCommandError without running a real command", async () => {
    const child = createChild();
    const pending = runExternalCliJsonCommand(["daemon", "status", "--json"]);
    child.stderr.emit(
      "data",
      Buffer.from(JSON.stringify({ error: { code: "DAEMON_UNREACHABLE", message: "offline" } })),
    );
    child.emit("close", 7);

    const error = await pending.catch((value: unknown) => value);
    expect(error).toBeInstanceOf(ExternalCliCommandError);
    expect(error).toMatchObject({
      message: JSON.stringify({ error: { code: "DAEMON_UNREACHABLE", message: "offline" } }),
      code: "DAEMON_UNREACHABLE",
      error: { code: "DAEMON_UNREACHABLE", message: "offline" },
    });
  });

  it("rejects text failures with trimmed stderr and rejects JSON output that has no JSON payload", async () => {
    const textChild = createChild();
    const textPending = runExternalCliTextCommand(["daemon", "stop"]);
    textChild.stderr.emit("data", Buffer.from("  permission denied\n"));
    textChild.emit("close", 1);
    await expect(textPending).rejects.toThrow("permission denied");

    const jsonChild = createChild();
    const jsonPending = runExternalCliJsonCommand(["daemon", "status", "--json"]);
    jsonChild.stdout.emit("data", Buffer.from("daemon is alive"));
    jsonChild.emit("close", 0);
    await expect(jsonPending).rejects.toThrow(
      "CLI command output contained no JSON. Output: daemon is alive",
    );
  });

  it("clears the timeout after a child error and never kills an already failed child", async () => {
    vi.useFakeTimers();
    try {
      const child = createChild();
      const pending = runExternalCliJsonCommand(["daemon", "status", "--json"]);
      const childError = new Error("spawn unavailable");
      child.emit("error", childError);

      await expect(pending).rejects.toBe(childError);
      await vi.advanceTimersByTimeAsync(17_000);
      expect(child.kill).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
