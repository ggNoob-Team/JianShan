import { lstatSync } from "node:fs";
import { cp, lstat, mkdtemp, realpath, rename, rm } from "node:fs/promises";
import path from "node:path";
import { defaultPaseoHome, legacyPaseoHome } from "./paseo-home.js";
import { loadPersistedConfig } from "./persisted-config.js";
import { getPidLockInfo, isPidLockOwnerRunning } from "./pid-lock.js";
import { ensurePrivateDirectory, ensurePrivateFile } from "./private-files.js";

// Only exclude process-owned state at its exact location. A checkout or plugin
// can contain files with the same names, including its own runtime directory.
const transient = new Set([
  "paseo.pid",
  "daemon.pid",
  "local-credential",
  path.join("admin", "server.json"),
  path.join("runtime", "managed-processes"),
]);

export class LegacyDaemonRunningError extends Error {
  constructor(pid: number) {
    super(
      `Legacy daemon (PID ${pid}) is still using ~/.paseo. Run paseo daemon stop --home ~/.paseo before starting QianDaoLake.`,
    );
  }
}

export async function checkLegacyOwner(home: string) {
  if (path.relative(defaultPaseoHome(), home) !== "") return;
  const lock = await getPidLockInfo(legacyPaseoHome());
  if (lock && isPidLockOwnerRunning(lock)) throw new LegacyDaemonRunningError(lock.pid);
}

type Progress = (message: string) => void;

async function copyLegacyHome(staging: string, report: Progress) {
  const source = await realpath(legacyPaseoHome());
  report("Copying ~/.paseo to ~/.qiandaolake. Keep the old daemon stopped until copying finishes.");
  let count = 0;
  let lastReport = Date.now();
  await cp(source, staging, {
    recursive: true,
    verbatimSymlinks: true,
    filter: async (file) => {
      if (transient.has(path.relative(source, file))) return false;
      const info = await lstat(file);
      if (!info.isDirectory() && !info.isFile() && !info.isSymbolicLink()) return false;
      if (info.isFile()) count++;
      if (Date.now() - lastReport >= 5000) {
        report(`Migrating ~/.paseo: ${count} files processed…`);
        lastReport = Date.now();
      }
      return true;
    },
  });
  await checkLegacyOwner(defaultPaseoHome());
}

function exists(file: string) {
  return lstatSync(file, { throwIfNoEntry: false }) !== undefined;
}

/** A published home must never be mistaken for an interrupted copy. */
export async function initializeDefaultPaseoHome(home: string, report: Progress = () => {}) {
  if (path.relative(defaultPaseoHome(), home) !== "") return;
  const config = path.join(home, "config.json");
  if (exists(home)) {
    if (!exists(config)) loadPersistedConfig(home);
    return;
  }
  const migrating = exists(legacyPaseoHome());
  if (migrating) await checkLegacyOwner(home);
  const staging = await mkdtemp(`${home}.initializing-`);
  try {
    if (migrating) await copyLegacyHome(staging, report);
    ensurePrivateDirectory(staging);
    const stagedConfig = path.join(staging, "config.json");
    const info = lstatSync(stagedConfig, { throwIfNoEntry: false });
    if (!info) loadPersistedConfig(staging);
    else if (info.isFile()) ensurePrivateFile(stagedConfig);
    // A concurrent installer may have published a complete home first.
    if (exists(home)) return;
    try {
      await rename(staging, home);
    } catch (error) {
      if (!exists(config)) throw error;
      return;
    }
    if (migrating)
      report("Migration to ~/.qiandaolake complete. The original ~/.paseo was retained.");
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
