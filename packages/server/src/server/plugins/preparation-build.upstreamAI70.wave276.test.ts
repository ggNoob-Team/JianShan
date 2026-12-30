import { ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginManifest } from "./manifest.js";

const boundary = vi.hoisted(() => ({ spawnProcess: vi.fn() }));
vi.mock("../../utils/spawn.js", () => ({ spawnProcess: boundary.spawnProcess }));

const { runPluginBuild } = await import("./preparation-build.js");

class MemoryChild extends ChildProcess {
  override readonly stdout = new PassThrough();
  override readonly stderr = new PassThrough();
}

function createChild(): MemoryChild {
  return new MemoryChild();
}

function logger() {
  return { info: vi.fn<(data: Record<string, unknown>, message: string) => void>() };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("runPluginBuild upstream AI70 Wave276", () => {
  it("forwards commands, cwd, and environment and publishes stdout/stderr", async () => {
    const child = createChild();
    boundary.spawnProcess.mockReturnValue(child);
    const logs = logger();
    const environment = { NODE_ENV: "test", PLUGIN_TOKEN: "memory" };
    const build: PluginManifest["build"] = [["npm", "run", "build"]];
    const running = runPluginBuild("/memory/plugin", build, logs, environment);
    child.stdout.write("built\n");
    child.stderr.write("notice\n");
    child.emit("close", 0);
    await running;

    expect(boundary.spawnProcess).toHaveBeenCalledWith("npm", ["run", "build"], {
      cwd: "/memory/plugin",
      env: environment,
    });
    expect(logs.info).toHaveBeenCalledWith(
      { directory: "/memory/plugin", command: ["npm", "run", "build"] },
      "Running plugin build command",
    );
    expect(logs.info).toHaveBeenCalledWith(
      { directory: "/memory/plugin", command: ["npm", "run", "build"], output: "built\n" },
      "Plugin build stdout",
    );
    expect(logs.info).toHaveBeenCalledWith(
      { directory: "/memory/plugin", command: ["npm", "run", "build"], output: "notice\n" },
      "Plugin build stderr",
    );
  });

  it("keeps only the last output limit bytes in a nonzero-exit error", async () => {
    const child = createChild();
    boundary.spawnProcess.mockReturnValue(child);
    const logs = logger();
    const prefix = "prefix-".repeat(20_000);
    const suffix = "TAIL-MARKER";
    const running = runPluginBuild("/memory/plugin", [["builder", "compile"]], logs, {});
    child.stdout.write(prefix + suffix);
    child.emit("close", 7);

    await expect(running).rejects.toThrow(/Plugin build command failed \(exit 7\)/);
    await expect(running).rejects.toThrow(/TAIL-MARKER/);
    expect(logs.info).toHaveBeenCalledTimes(2);
  });

  it("reports a startup error and clears it before the next command can succeed", async () => {
    const failed = createChild();
    const recovered = createChild();
    boundary.spawnProcess.mockReturnValueOnce(failed).mockReturnValueOnce(recovered);
    const logs = logger();
    const first = runPluginBuild("/memory/plugin", [["missing-tool", "build"]], logs, {});
    failed.emit("error", new Error("ENOENT: missing-tool"));
    failed.emit("close", null);
    await expect(first).rejects.toThrow(
      'Plugin build command failed to start: "missing-tool" "build"\nENOENT: missing-tool',
    );

    const second = runPluginBuild("/memory/plugin", [["working-tool", "build"]], logs, {});
    recovered.emit("close", 0);
    await expect(second).resolves.toBeUndefined();
    expect(boundary.spawnProcess).toHaveBeenCalledTimes(2);
  });

  it("formats stderr for a nonzero exit and allows a later build invocation to recover", async () => {
    const failed = createChild();
    const recovered = createChild();
    boundary.spawnProcess.mockReturnValueOnce(failed).mockReturnValueOnce(recovered);
    const logs = logger();

    const first = runPluginBuild("/memory/plugin", [["tool", "first"]], logs, {});
    failed.stderr.write("compile failed");
    failed.emit("close", 2);
    await expect(first).rejects.toThrow(
      'Plugin build command failed (exit 2): "tool" "first"\ncompile failed',
    );

    const second = runPluginBuild("/memory/plugin", [["tool", "second"]], logs, {});
    recovered.stdout.write("recovered");
    recovered.emit("close", 0);
    await expect(second).resolves.toBeUndefined();
    expect(logs.info).toHaveBeenCalledWith(
      { directory: "/memory/plugin", command: ["tool", "second"], output: "recovered" },
      "Plugin build stdout",
    );
  });
});
