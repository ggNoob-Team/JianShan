import type { SpawnOptions } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { createEditorTargetRuntime } from "./runtime.js";

vi.mock("electron", () => ({
  app: { isPackaged: false },
  shell: { openPath: vi.fn(), showItemInFolder: vi.fn() },
}));

interface SpawnRecord {
  command: string;
  args: string[];
  options: SpawnOptions;
  unrefed: boolean;
}

class LaneSpawnedProcess {
  public constructor(private readonly record: SpawnRecord) {}

  public once(event: "error", handler: (error: Error) => void): this;
  public once(event: "spawn", handler: () => void): this;
  public once(event: "error" | "spawn", handler: ((error: Error) => void) | (() => void)): this {
    if (event === "spawn") Reflect.apply(handler, undefined, []);
    return this;
  }

  public unref(): void {
    this.record.unrefed = true;
  }
}

describe("editor target runtime lane I behavior", () => {
  it("resolves a POSIX command and removes Paseo control variables from detached launches", async () => {
    const records: SpawnRecord[] = [];
    const runtime = createEditorTargetRuntime({
      platform: "linux",
      env: {
        PATH: "/opt/editor/bin:/usr/bin",
        PASEO_NODE_ENV: "desktop",
        PASEO_DESKTOP_MANAGED: "true",
        PASEO_SUPERVISED: "true",
        ELECTRON_RUN_AS_NODE: "1",
        ELECTRON_NO_ATTACH_CONSOLE: "1",
      },
      pathExists: (targetPath) => targetPath === "/opt/editor/bin/code",
      spawn: (command, args, options) => {
        const record = { command, args, options, unrefed: false };
        records.push(record);
        return new LaneSpawnedProcess(record);
      },
    });

    expect(runtime.resolveCommand(["missing", "code"])).toBe("/opt/editor/bin/code");
    await runtime.spawnDetached({ command: "/opt/editor/bin/code", args: ["/repo"] });

    expect(records).toEqual([
      {
        command: "/opt/editor/bin/code",
        args: ["/repo"],
        options: {
          detached: true,
          env: { PATH: "/opt/editor/bin:/usr/bin" },
          shell: false,
          stdio: "ignore",
        },
        unrefed: true,
      },
    ]);
  });

  it("normalizes openPath failures and forwards reveal/icon adapters", async () => {
    const revealed: string[] = [];
    const runtime = createEditorTargetRuntime({
      platform: "linux",
      openPath: async () => "permission denied",
      revealPath: (targetPath) => revealed.push(targetPath),
      loadIcon: async () => ({ kind: "symbol", name: "terminal" }),
    });

    await expect(runtime.openPath("/repo/file.ts")).rejects.toThrow("permission denied");
    runtime.revealPath("/repo/file.ts");
    await expect(runtime.loadIcon("typescript")).resolves.toEqual({
      kind: "symbol",
      name: "terminal",
    });
    expect(revealed).toEqual(["/repo/file.ts"]);
    expect(runtime.isAbsolutePath("/repo/file.ts")).toBe(true);
    expect(runtime.isAbsolutePath("relative/file.ts")).toBe(false);
    expect(runtime.hasMacApplication("Visual Studio Code")).toBe(false);
  });
});
