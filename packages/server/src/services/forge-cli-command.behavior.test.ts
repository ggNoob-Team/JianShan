import { z } from "zod";
import { beforeEach, describe, expect, test, vi } from "vitest";

import {
  bufferOrStringToString,
  createCachedCliPathResolver,
  createForgeCliRunner,
  defaultResolveRemoteUrl,
  ForgeAuthenticationError,
  ForgeCliMissingError,
  ForgeCommandError,
  probeHostViaCliAuthStatus,
  type ForgeCliRunnerErrorClasses,
  normalizeCliCommandError,
  parseCliJsonOutput,
} from "./forge-cli-command.js";

import {
  findExecutable,
  invalidateExecutableCache,
} from "../executable-resolution/executable-resolution.js";
import { execCommand } from "../utils/spawn.js";
import type { RunGitCommand } from "../utils/run-git-command.js";

const readOrigin = vi.hoisted(() => vi.fn<RunGitCommand>());
vi.mock("../utils/run-git-command.js", () => ({ createRunGitCommand: () => readOrigin }));
vi.mock("../utils/spawn.js", () => ({ execCommand: vi.fn() }));
vi.mock("../executable-resolution/executable-resolution.js", () => ({
  findExecutable: vi.fn(),
  invalidateExecutableCache: vi.fn(),
}));

class FakeCommandError extends Error {
  readonly stderr: string;
  constructor(stderr: string) {
    super(stderr);
    this.stderr = stderr;
  }
}

describe("forge CLI result normalization", () => {
  test("decodes strings and buffers and validates JSON output", () => {
    expect(bufferOrStringToString("plain")).toBe("plain");
    expect(bufferOrStringToString(Buffer.from("buffered"))).toBe("buffered");
    expect(bufferOrStringToString(42)).toBe("");
    expect(
      parseCliJsonOutput({
        commandName: "forge",
        args: ["repo", "view"],
        cwd: "/workspace/project",
        stdout: '{"id":"repo-1"}',
        schema: z.object({ id: z.string() }),
        createCommandError: (params) => new FakeCommandError(params.stderr),
      }),
    ).toEqual({ id: "repo-1" });
  });

  test("turns invalid JSON and missing commands into actionable command errors", () => {
    const createCommandError = (params: { stderr: string }) => new FakeCommandError(params.stderr);
    expect(() =>
      parseCliJsonOutput({
        commandName: "forge",
        args: ["repo", "view"],
        cwd: "/workspace/project",
        stdout: "not json",
        schema: z.object({ id: z.string() }),
        createCommandError,
      }),
    ).toThrow("forge did not return valid JSON (8 bytes)");

    const missing = normalizeCliCommandError({
      error: { code: "ENOENT", message: "spawn forge ENOENT" },
      args: ["repo", "view"],
      cwd: "/workspace/project",
      commandName: "forge",
      isAlreadyClassified: () => false,
      isCommandError: (error): error is FakeCommandError => error instanceof FakeCommandError,
      isAuthFailureText: () => false,
      createAuthError: (stderr) => new Error(`auth: ${stderr}`),
      createMissingError: () => new Error("forge is not installed"),
      createCommandError: (params) => new FakeCommandError(params.stderr),
    });
    expect(missing.message).toBe("forge is not installed");
  });
});

const errorClasses: ForgeCliRunnerErrorClasses = {
  isAlreadyClassified: (error) =>
    error instanceof ForgeCliMissingError || error instanceof ForgeAuthenticationError,
  isCommandError: (error): error is ForgeCommandError => error instanceof ForgeCommandError,
  createAuthError: (stderr) => new ForgeAuthenticationError("Sign in", { stderr }),
  createMissingError: () => new ForgeCliMissingError("Missing forge"),
  createCommandError: (params) =>
    new ForgeCommandError({ brand: "Forge", binary: "forge" }, params),
};
const cwd = "/virtual/checkout";
const args = ["repo", "view"];
function runner(resolveExecutablePath?: () => Promise<string | null>) {
  return createForgeCliRunner({
    binary: "forge",
    timeoutMs: 750,
    envOverlay: { NO_PROMPT: "1", FORMAT: "plain" },
    isAuthFailureText: (text) => text.includes("login required"),
    errorClasses,
    resolveExecutablePath,
  });
}

describe("offline forge launch boundary", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });
  test("shares misses until expiry, retries resolver failures and ignores stale invalidation", async () => {
    let clock = 0;
    const unavailable = new Error("path lookup interrupted");
    const lookup = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(unavailable)
      .mockResolvedValueOnce("/new/forge")
      .mockResolvedValueOnce("/next/forge");
    const resolvePath = createCachedCliPathResolver(lookup, {
      now: () => clock,
      negativeTtlMs: 50,
    });
    const pending = resolvePath();
    expect(resolvePath()).toBe(pending);
    expect(await pending).toBeNull();
    clock = 49;
    expect(await resolvePath()).toBeNull();
    expect(lookup).toHaveBeenCalledTimes(1);
    clock = 50;
    await expect(resolvePath()).rejects.toBe(unavailable);
    expect(await resolvePath()).toBe("/new/forge");
    resolvePath.invalidate("/old/forge");
    expect(await resolvePath()).toBe("/new/forge");
    resolvePath.invalidate("/new/forge");
    expect(await resolvePath()).toBe("/next/forge");
    expect(lookup).toHaveBeenCalledTimes(4);
  });

  test("reroutes one failed launch to the new binary with the exact request overlay and keeps it cached", async () => {
    const resolvePath = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValueOnce("/old/forge")
      .mockResolvedValueOnce("/new/forge");
    const cli = runner(resolvePath);
    const response = { stdout: '{"ok":true}', stderr: "" };
    vi.mocked(execCommand)
      .mockRejectedValueOnce(Object.assign(new Error("moved"), { code: "ENOENT" }))
      .mockResolvedValue(response);
    const options = { cwd, envOverlay: { FORMAT: "json", PROJECT: "test" } };
    expect(await cli.run(args, options)).toEqual(response);
    expect(await cli.run(args, options)).toEqual(response);
    const expected = {
      cwd,
      envOverlay: { NO_PROMPT: "1", FORMAT: "json", PROJECT: "test" },
      maxBuffer: 10485760,
      timeout: 750,
      killSignal: "SIGKILL",
    };
    expect(vi.mocked(execCommand).mock.calls).toEqual([
      ["/old/forge", args, expected],
      ["/new/forge", args, expected],
      ["/new/forge", args, expected],
    ]);
    expect(resolvePath).toHaveBeenCalledTimes(2);
    expect(invalidateExecutableCache).toHaveBeenCalledExactlyOnceWith("/old/forge");
  });

  test("does not retry the identical binary and distinguishes a removed executable from a failed command", async () => {
    const lookup = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValueOnce("/current")
      .mockResolvedValueOnce("/current")
      .mockResolvedValueOnce(null);
    const cli = runner(lookup);
    const denied = Object.assign(new Error("not executable"), { code: "EACCES" });
    vi.mocked(execCommand).mockRejectedValue(denied);
    await expect(cli.run(args, { cwd })).rejects.toBe(denied);
    expect(execCommand).toHaveBeenCalledTimes(1);
    await expect(cli.run(args, { cwd })).rejects.toBeInstanceOf(ForgeCliMissingError);
    expect(execCommand).toHaveBeenCalledTimes(2);
    expect(lookup).toHaveBeenCalledTimes(3);
  });

  test("routes explicit paths directly and resolves alternate command names independently", async () => {
    const resolvePath = vi.fn(async () => "/default");
    const cli = runner(resolvePath);
    vi.mocked(findExecutable).mockResolvedValueOnce(null).mockResolvedValueOnce("/alias");
    vi.mocked(execCommand).mockResolvedValue({ stdout: "fixture", stderr: "" });
    await expect(cli.run(args, { cwd, executablePath: "absent" })).rejects.toThrow("Missing forge");
    expect(await cli.run(args, { cwd, executablePath: "alias" })).toEqual({
      stdout: "fixture",
      stderr: "",
    });
    expect(await cli.run(args, { cwd, executablePath: "/absolute/forge" })).toEqual({
      stdout: "fixture",
      stderr: "",
    });
    expect(vi.mocked(findExecutable).mock.calls).toEqual([["absent"], ["alias"]]);
    expect(vi.mocked(execCommand).mock.calls.map(([command]) => command)).toEqual([
      "/alias",
      "/absolute/forge",
    ]);
    expect(resolvePath).not.toHaveBeenCalled();
  });

  test("keeps rejected GraphQL data, timeout diagnostics and schema paths distinct from authentication failures", () => {
    const cli = runner();
    const error = cli.normalizeError(
      { code: 2, stdout: Buffer.from('{"data":{"partial":1}}'), stderr: Buffer.from("bad field") },
      { args, cwd },
    );
    expect(error).toMatchObject({
      kind: "command-error",
      exitCode: 2,
      stdout: '{"data":{"partial":1}}',
      stderr: "bad field",
      args,
      cwd,
    });
    expect(cli.normalizeError(error, { args, cwd })).toBe(error);
    const auth = cli.normalizeError({ code: 1, stderr: "login required" }, { args, cwd });
    expect(auth).toMatchObject({ kind: "auth-failure", stderr: "login required" });
    expect(cli.normalizeError(auth, { args, cwd })).toBe(auth);
    expect(
      cli.normalizeError({ killed: true, stdout: "partial" }, { args, cwd, timeoutMs: 15 }),
    ).toMatchObject({
      exitCode: null,
      stdout: "partial",
      stderr:
        "forge was terminated before completing (timed out after 15ms or exceeded the output limit)",
    });
    expect(cli.normalizeError("invalid response", { args, cwd })).toMatchObject({
      exitCode: null,
      stderr: "invalid response",
    });
    expect(() =>
      parseCliJsonOutput({
        commandName: "forge",
        args,
        cwd,
        stdout: '{"repo":{"id":false}}',
        schema: z.object({ repo: z.object({ id: z.string() }) }),
        createCommandError: errorClasses.createCommandError,
      }),
    ).toThrow("Could not read forge response: unexpected value at repo.id");
  });

  test("reads origin through the injected Git runner and only trusts a successful host-specific probe", async () => {
    readOrigin
      .mockResolvedValueOnce({
        stdout: " git@host:org/repo.git\n",
        stderr: "",
        exitCode: 0,
        signal: null,
        truncated: false,
      })
      .mockRejectedValueOnce(new Error("not a checkout"));
    expect(await defaultResolveRemoteUrl(cwd)).toBe("git@host:org/repo.git");
    expect(await defaultResolveRemoteUrl(cwd)).toBeNull();
    expect(readOrigin).toHaveBeenCalledWith(["config", "--get", "remote.origin.url"], { cwd });
    const probe = { cli: "forge", host: "enterprise.example.test", envOverlay: { NO_PROMPT: "1" } };
    vi.mocked(findExecutable).mockResolvedValue("/virtual/bin/forge");
    vi.mocked(execCommand)
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValueOnce({ stdout: "ok", stderr: "" });
    expect(await probeHostViaCliAuthStatus(probe)).toBe(false);
    expect(await probeHostViaCliAuthStatus(probe)).toBe(true);
    expect(execCommand).toHaveBeenCalledTimes(2);
    expect(execCommand).toHaveBeenLastCalledWith(
      "/virtual/bin/forge",
      ["auth", "status", "--hostname", probe.host],
      { envOverlay: probe.envOverlay, timeout: 10000, killSignal: "SIGKILL" },
    );
  });
});
