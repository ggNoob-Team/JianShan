import { chmod, cp, lstat, mkdtemp, realpath, rename, rm } from "node:fs/promises";
import path from "node:path";
import { defaultPaseoHome, legacyPaseoHome } from "./paseo-home.js";
import { loadPersistedConfigAsync } from "./persisted-config.js";
import { getPidLockInfo, isPidLockOwnerRunning } from "./pid-lock.js";
import { PRIVATE_DIRECTORY_MODE, ensurePrivateFileAsync } from "./private-files.js";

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

async function inspectHomeEntry(file: string) {
  try {
    return await lstat(file);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

async function prepareStagedHome(staging: string): Promise<void> {
  if (process.platform !== "win32") await chmod(staging, PRIVATE_DIRECTORY_MODE);
  const stagedConfig = path.join(staging, "config.json");
  const info = await inspectHomeEntry(stagedConfig);
  if (!info) await loadPersistedConfigAsync(staging);
  else if (info.isFile()) await ensurePrivateFileAsync(stagedConfig);
}

/** A published home must never be mistaken for an interrupted copy. */
export async function initializeDefaultPaseoHome(home: string, report: Progress = () => {}) {
  if (path.relative(defaultPaseoHome(), home) !== "") return;
  const config = path.join(home, "config.json");
  if (await inspectHomeEntry(home)) {
    if (!(await inspectHomeEntry(config))) await loadPersistedConfigAsync(home);
    return;
  }
  const migrating = (await inspectHomeEntry(legacyPaseoHome())) !== null;
  if (migrating) await checkLegacyOwner(home);
  const staging = await mkdtemp(`${home}.initializing-`);
  try {
    if (migrating) await copyLegacyHome(staging, report);
    await prepareStagedHome(staging);
    // A concurrent installer may have published a complete home first.
    if (await inspectHomeEntry(home)) return;
    try {
      await rename(staging, home);
    } catch (error) {
      if (!(await inspectHomeEntry(config))) throw error;
      return;
    }
    if (migrating)
      report("Migration to ~/.qiandaolake complete. The original ~/.paseo was retained.");
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
