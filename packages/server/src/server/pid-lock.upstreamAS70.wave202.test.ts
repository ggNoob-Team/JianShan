import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";

import { createTempDir, removeTempDir } from "../test-utils/temp-dir.js";
import {
  acquirePidLock,
  getPidLockInfo,
  isLocked,
  refreshPidLock,
  releasePidLock,
  type PidLockInfo,
  PidLockError,
  updatePidLock,
} from "./pid-lock.js";

const homes: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const home of homes.splice(0).toReversed()) await removeTempDir(home);
});

async function createHome(): Promise<string> {
  const home = await createTempDir("paseo-pid-lock-upstream-as-wave202-", { cleanup: "manual" });
  homes.push(home);
  return home;
}

function pidPath(home: string): string {
  return join(home, "paseo.pid");
}

describe("PID lock lifecycle and conflict recovery", () => {
  test("creates, refreshes, updates, checks, and releases one isolated lock", async () => {
    const home = await createHome();
    const killProbe = vi.spyOn(process, "kill").mockReturnValue(true);

    await acquirePidLock(home, "127.0.0.1:6767", { ownerPid: 5101 });
    const created = await getPidLockInfo(home);
    expect(created).toMatchObject({
      pid: 5101,
      listen: "127.0.0.1:6767",
      heartbeat: true,
    });
    expect(created?.startedAt).toEqual(expect.any(String));
    expect(created?.hostname).toEqual(expect.any(String));
    expect(created?.uid).toEqual(expect.any(Number));
    expect(existsSync(pidPath(home))).toBe(true);

    await expect(isLocked(home)).resolves.toMatchObject({ locked: true, info: created });
    expect(killProbe).toHaveBeenCalledWith(5101, 0);

    await refreshPidLock(home, { ownerPid: 5101 });
    await updatePidLock(
      home,
      {
        listen: "127.0.0.1:6768",
        serverId: "srv_synthetic",
        ownerEndpoint: "https://synthetic.invalid/daemon",
      },
      { ownerPid: 5101 },
    );
    expect(await getPidLockInfo(home)).toMatchObject({
      pid: 5101,
      listen: "127.0.0.1:6768",
      serverId: "srv_synthetic",
      ownerEndpoint: "https://synthetic.invalid/daemon",
    });

    await updatePidLock(home, { listen: null, serverId: null }, { ownerPid: 5101 });
    const clearedEndpoint = await getPidLockInfo(home);
    expect(clearedEndpoint).toMatchObject({ pid: 5101, listen: null, serverId: null });
    expect(clearedEndpoint).not.toHaveProperty("ownerEndpoint");

    const startedAt = clearedEndpoint?.startedAt;
    expect(startedAt).toEqual(expect.any(String));
    await releasePidLock(home, { ownerPid: 5102, startedAt });
    expect(await getPidLockInfo(home)).toEqual(clearedEndpoint);
    await releasePidLock(home, { ownerPid: 5101, startedAt });
    await expect(getPidLockInfo(home)).resolves.toBeNull();
    await expect(isLocked(home)).resolves.toEqual({ locked: false });
  });

  test("rejects a live conflict, then replaces an abandoned lock and recovers from an empty file", async () => {
    const home = await createHome();
    vi.spyOn(process, "kill").mockReturnValue(true);

    await acquirePidLock(home, "synthetic:first", { ownerPid: 5201 });
    const liveLock = await getPidLockInfo(home);
    expect(liveLock).toMatchObject({ pid: 5201, listen: "synthetic:first" });

    await expect(
      acquirePidLock(home, "synthetic:second", { ownerPid: 5202 }),
    ).rejects.toMatchObject({
      name: "PidLockError",
      existingLock: liveLock,
    });
    expect(await getPidLockInfo(home)).toEqual(liveLock);

    const abandoned: PidLockInfo = {
      pid: 5201,
      startedAt: "2000-01-01T00:00:00.000Z",
      hostname: "synthetic-host",
      uid: 1234,
      listen: "synthetic:first",
      heartbeat: true,
      bootId: "different-synthetic-boot",
    };
    await writeFile(pidPath(home), JSON.stringify(abandoned));
    await expect(isLocked(home)).resolves.toEqual({ locked: false, info: abandoned });

    await acquirePidLock(home, "synthetic:recovered", { ownerPid: 5202 });
    expect(await getPidLockInfo(home)).toMatchObject({
      pid: 5202,
      listen: "synthetic:recovered",
    });

    await writeFile(pidPath(home), "");
    await acquirePidLock(home, "synthetic:empty-recovered", { ownerPid: 5203 });
    expect(await getPidLockInfo(home)).toMatchObject({
      pid: 5203,
      listen: "synthetic:empty-recovered",
    });
    expect(JSON.parse(await readFile(pidPath(home), "utf8"))).toMatchObject({
      pid: 5203,
      listen: "synthetic:empty-recovered",
    });
  });

  test("keeps ownership errors actionable and tolerates release after the file disappears", async () => {
    const home = await createHome();
    vi.spyOn(process, "kill").mockReturnValue(true);
    await acquirePidLock(home, null, { ownerPid: 5301 });

    await expect(refreshPidLock(home, { ownerPid: 5302 })).rejects.toMatchObject({
      message: "Cannot refresh PID lock owned by PID 5301",
      existingLock: expect.objectContaining({ pid: 5301 }),
    });
    await expect(
      updatePidLock(home, { listen: "synthetic", serverId: "srv" }, { ownerPid: 5302 }),
    ).rejects.toMatchObject({
      message: "Cannot update PID lock owned by PID 5301",
      existingLock: expect.objectContaining({ pid: 5301 }),
    });

    await releasePidLock(home, { ownerPid: 5301 });
    await expect(releasePidLock(home, { ownerPid: 5301 })).resolves.toBeUndefined();
    await expect(getPidLockInfo(home)).resolves.toBeNull();
    await expect(refreshPidLock(home, { ownerPid: 5301 })).rejects.toBeInstanceOf(PidLockError);
  });
});
