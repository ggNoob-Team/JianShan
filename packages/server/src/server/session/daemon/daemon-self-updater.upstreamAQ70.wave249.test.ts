import { describe, expect, test } from "vitest";

import {
  DaemonSelfUpdateInProgressError,
  DaemonSelfUpdater,
  type DaemonSelfUpdatePhase,
  type DaemonSelfUpdateRuntime,
} from "./daemon-self-updater.js";
import type { CommandResult, NpmGlobalPaseoInstall } from "./npm-global-cli.js";

const install = (version: string): NpmGlobalPaseoInstall => ({
  version,
  packagePath: "/offline/node_modules/@getpaseo/cli",
  globalRootPath: "/offline",
  isLinked: false,
});

function runtime(input: {
  inspections: Array<NpmGlobalPaseoInstall | Error>;
  installResult?: CommandResult;
  calls?: string[];
}): DaemonSelfUpdateRuntime {
  const calls = input.calls ?? [];
  return {
    npm: {
      inspect: async () => {
        calls.push("inspect");
        const value = input.inspections.shift();
        if (!value) throw new Error("unexpected inspect");
        if (value instanceof Error) throw value;
        return value;
      },
      install: async () => {
        calls.push("install");
        return input.installResult ?? { exitCode: 0, stdout: "updated", stderr: "" };
      },
    },
    installOrigin: {
      resolveCurrentServerPackageRoot: () =>
        "/offline/node_modules/@getpaseo/cli/node_modules/@getpaseo/server",
    },
  };
}

function logger() {
  const errors: string[] = [];
  const warnings: string[] = [];
  return {
    errors,
    warnings,
    error: (_obj: object, message?: string) => {
      if (message) errors.push(message);
    },
    warn: (_obj: object, message?: string) => {
      if (message) warnings.push(message);
    },
  };
}

describe("DaemonSelfUpdater upstream AQ70 Wave249", () => {
  test("rejects concurrent updates while releasing the lock for a later retry", async () => {
    let release!: (result: CommandResult) => void;
    let started!: () => void;
    const installStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const calls: string[] = [];
    let installCount = 0;
    const updater = new DaemonSelfUpdater({
      npm: {
        inspect: async () => {
          calls.push("inspect");
          return install("0.1.15");
        },
        install: async () => {
          calls.push("install");
          installCount += 1;
          if (installCount === 1) {
            started();
            return new Promise<CommandResult>((resolve) => {
              release = resolve;
            });
          }
          return { exitCode: 0, stdout: "updated", stderr: "" };
        },
      },
      installOrigin: {
        resolveCurrentServerPackageRoot: () =>
          "/offline/node_modules/@getpaseo/cli/node_modules/@getpaseo/server",
      },
    });
    const log = logger();
    const first = updater.update({
      daemonVersion: "0.1.15",
      desktopManaged: false,
      onProgress: () => {},
      logger: log,
    });
    await installStarted;
    await expect(
      updater.update({
        daemonVersion: "0.1.15",
        desktopManaged: false,
        onProgress: () => {},
        logger: log,
      }),
    ).rejects.toBeInstanceOf(DaemonSelfUpdateInProgressError);
    release({ exitCode: 1, stdout: "", stderr: "temporary npm error" });
    await expect(first).resolves.toMatchObject({ success: false, error: "temporary npm error" });
    await expect(
      updater.update({
        daemonVersion: "0.1.15",
        desktopManaged: false,
        onProgress: () => {},
        logger: log,
      }),
    ).resolves.toMatchObject({ success: true });
    expect(calls).toEqual(["inspect", "install", "inspect", "install", "inspect"]);
  });

  test("reports install errors, progress, logger output, and recovers on retry", async () => {
    const phases: DaemonSelfUpdatePhase[] = [];
    const log = logger();
    const updater = new DaemonSelfUpdater(
      runtime({
        inspections: [install("0.1.15"), install("0.1.15")],
        installResult: { exitCode: 7, stdout: "", stderr: "npm failed" },
      }),
    );
    await expect(
      updater.update({
        daemonVersion: "0.1.15",
        desktopManaged: false,
        onProgress: (phase) => phases.push(phase),
        logger: log,
      }),
    ).resolves.toEqual({ success: false, error: "npm failed", newVersion: null });
    expect(phases).toEqual(["starting", "downloading", "installing"]);
    expect(log.errors).toEqual(["Daemon self-update failed"]);
  });

  test("tracks a successful update and tolerates post-install inspect failure", async () => {
    const phases: DaemonSelfUpdatePhase[] = [];
    const log = logger();
    const updater = new DaemonSelfUpdater(
      runtime({
        inspections: [install("0.1.15"), new Error("inspect unavailable")],
      }),
    );
    await expect(
      updater.update({
        daemonVersion: "0.1.15",
        desktopManaged: false,
        onProgress: (phase) => phases.push(phase),
        logger: log,
      }),
    ).resolves.toEqual({ success: true, error: null, newVersion: null });
    expect(phases).toEqual(["starting", "downloading", "installing", "complete"]);
    expect(log.warnings).toEqual(["Unable to read updated npm package version"]);
  });
});
