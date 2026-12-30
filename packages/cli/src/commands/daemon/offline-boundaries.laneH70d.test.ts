import { Command } from "commander";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureDaemonAutostart, runAutostart, updatedStartup } from "./autostart.js";
import { runDaemonReloadCommand } from "./reload.js";
import { runSetPasswordCommand } from "./set-password.js";

const mocks = vi.hoisted(() => ({ connectToDaemon: vi.fn() }));
vi.mock("../../utils/client.js", () => ({ connectToDaemon: mocks.connectToDaemon }));

const temporaryDirectories: string[] = [];
const instanceTarget = (home: string) => ({ kind: "instance" as const, home });

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

describe("offline daemon command boundaries", () => {
  it("does not touch startup services when autostart is disabled by environment", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "paseo-daemon-disabled-"));
    temporaryDirectories.push(home);

    await expect(
      ensureDaemonAutostart(home, "linux", { PASEO_AUTOSTART_DISABLED: "1" }),
    ).resolves.toBeNull();
  });

  it("rejects unsupported autostart platforms without mutating the fixture", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "paseo-daemon-platform-"));
    temporaryDirectories.push(home);

    await expect(runAutostart("enable", home, "freebsd", {})).rejects.toThrow(
      "Current-user autostart is not implemented for freebsd",
    );
    await expect(readFile(path.join(home, "autostart-preference.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("leaves unrelated startup files byte-for-byte unchanged", () => {
    const startup = [
      "[Service]",
      "Type=oneshot",
      "ExecStart=custom command",
      "RemainAfterExit=yes",
    ].join("\n");
    expect(updatedStartup(startup, "linux", { PASEO_CLI: "/new/paseo" })).toBe(startup);
    expect(updatedStartup("not a generated startup file", "win32", {})).toBe(
      "not a generated startup file",
    );
  });

  it("writes a password only inside the explicit temporary Paseo home", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "paseo-daemon-password-"));
    temporaryDirectories.push(home);

    const result = await runSetPasswordCommand(
      {
        daemonTarget: instanceTarget(home),
        promptPassword: async () => "correct horse battery staple",
      },
      new Command("test"),
    );

    expect(result.data.action).toBe("password_set");
    expect(result.data.configPath).toBe(path.join(home, "config.json"));
    expect(result.data.restartCommand).toBe(`paseo daemon restart --home ${JSON.stringify(home)}`);
    const persisted = JSON.parse(await readFile(path.join(home, "config.json"), "utf8")) as {
      daemon?: { auth?: { password?: string } };
    };
    expect(persisted.daemon?.auth?.password).toMatch(/^\$2[aby]\$12\$/);
    expect(persisted.daemon?.auth?.password).not.toBe("correct horse battery staple");
  });

  it("rejects password mismatch before creating a local config", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "paseo-daemon-password-mismatch-"));
    temporaryDirectories.push(home);
    let prompts = 0;

    await expect(
      runSetPasswordCommand(
        {
          daemonTarget: instanceTarget(home),
          promptPassword: async () => {
            prompts += 1;
            return prompts === 1 ? "first" : "second";
          },
        },
        new Command("test"),
      ),
    ).rejects.toMatchObject({ code: "PASSWORD_MISMATCH", message: "Passwords do not match" });
    expect(prompts).toBe(2);
    await expect(readFile(path.join(home, "config.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("reloads daemon configuration through one client and always closes it", async () => {
    const client = {
      reloadDaemonConfig: vi.fn(async () => ({
        appliedPaths: ["daemon.listen"],
        restartRequiredPaths: [],
        overrideControlledPaths: [],
      })),
      close: vi.fn(async () => undefined),
    };
    mocks.connectToDaemon.mockResolvedValue(client);

    const result = await runDaemonReloadCommand(
      { daemonTarget: { kind: "endpoint", host: "127.0.0.1:6767" } },
      new Command("test"),
    );

    expect(client.reloadDaemonConfig).toHaveBeenCalledOnce();
    expect(result.data).toEqual({
      restartCommand: 'paseo daemon restart --host "127.0.0.1:6767"',
      appliedPaths: ["daemon.listen"],
      restartRequiredPaths: [],
      overrideControlledPaths: [],
    });
    expect(client.close).toHaveBeenCalledOnce();
  });
});
