import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import type {
  ProviderInstallationLaunch,
  ProviderSessionConfig,
} from "@getpaseo/plugin/server/provider";
import { createAntigravityProvider } from "../provider.js";

const directories: string[] = [];

async function fakeLaunch(versionOutput: string): Promise<ProviderInstallationLaunch> {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-antigravity-process-"));
  directories.push(directory);
  const executable = path.join(directory, "agy.cjs");
  await writeFile(
    executable,
    `if (process.argv.includes("--version")) console.log(${JSON.stringify(versionOutput)});`,
  );
  return { command: process.execPath, args: [executable, "acp"], env: {}, resolved: true };
}

describe("Antigravity public process and installation behavior", () => {
  it("reports the minimum-version failure and recovery through the provider status API", async () => {
    const provider = createAntigravityProvider();
    const oldLaunch = await fakeLaunch("1.5.0");
    const newLaunch = await fakeLaunch("Antigravity 1.5.18\n");

    await expect(provider.status!({ launch: oldLaunch })).resolves.toMatchObject({
      available: false,
      diagnostic: expect.stringContaining("older than 1.5.1"),
    });
    await expect(provider.status!({ launch: newLaunch })).resolves.toMatchObject({
      available: true,
      diagnostic: expect.stringContaining("SSH session: no"),
    });
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  it("inspects a resolved local launch and reports a missing launch without spawning ACP", async () => {
    const provider = createAntigravityProvider();
    const launch = await fakeLaunch("1.5.18");

    await expect(
      provider.installation?.inspect!({ launch, signal: new AbortController().signal }),
    ).resolves.toEqual({
      status: "installed",
      version: "1.5.18",
    });
    await expect(
      provider.installation?.inspect!({ signal: new AbortController().signal }),
    ).resolves.toEqual({ status: "not_installed" });
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  });

  it("keeps session configuration values as the provider's public input contract", () => {
    const sessionConfig = {
      cwd: "/repo",
      env: {},
      mcpServers: {},
      settings: {},
      persist: true,
      model: "claude-sonnet",
      mode: "full-access",
    } satisfies ProviderSessionConfig;
    expect(sessionConfig).toEqual(
      expect.objectContaining({
        cwd: "/repo",
        model: "claude-sonnet",
        mode: "full-access",
      }),
    );
  });
});
