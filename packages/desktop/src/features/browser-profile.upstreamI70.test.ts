import { mkdtemp, mkdir, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserProfileCatalog } from "./browser-profile-catalog.js";
import {
  deleteBrowserProfilePartitionDirectories,
  getPaseoBrowserProfileSessions,
  getLegacyPaseoBrowserProfileSession,
  listBrowserPartitionDirectories,
  pruneOrphanedBrowserProfilePartitions,
  readHostBrowserProxyPartitions,
} from "./browser-profile.js";
import { getBrowserPartition } from "./browser-partition.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "paseo-browser-profile-upstream-i-"));
  temporaryDirectories.push(directory);
  return directory;
}

async function createPartitionDirectory(userData: string, partition: string): Promise<string> {
  const name = partition.replace(/^persist:/, "");
  const directory = path.join(userData, "Partitions", name);
  await mkdir(directory, { recursive: true });
  return name;
}

class LaneProfileSession {
  public constructor(public readonly partition: string) {}
  public async clearStorageData(): Promise<void> {}
  public async clearCache(): Promise<void> {}
  public async clearAuthCache(): Promise<void> {}
}

describe("browser profile catalog and partition isolation upstream behavior", () => {
  it("selects local, named, legacy, host, and live sessions by profile without duplicates", async () => {
    const userData = await temporaryDirectory();
    const namedPartition = getBrowserPartition({ kind: "local" }, "work");
    const defaultHostPartition = getBrowserPartition(
      { kind: "host", serverId: "srv-a" },
      "default",
    );
    const workHostPartition = getBrowserPartition({ kind: "host", serverId: "srv-a" }, "work");
    const legacyPartition = "persist:paseo-browser-1700000000000-abcd";
    const directories = [
      await createPartitionDirectory(userData, namedPartition),
      await createPartitionDirectory(userData, legacyPartition),
      await createPartitionDirectory(userData, defaultHostPartition),
      await createPartitionDirectory(userData, workHostPartition),
    ];
    const partitions: string[] = [];
    const sessions = {
      fromPartition(partition: string) {
        partitions.push(partition);
        return new LaneProfileSession(partition);
      },
    };
    const liveSession = new LaneProfileSession("persist:live-work");
    const hostPartitions = readHostBrowserProxyPartitions(["srv-a", workHostPartition, " srv-a "]);

    const all = getPaseoBrowserProfileSessions(sessions, directories, {
      hostPartitions,
      liveSessions: [liveSession],
    });
    const workOnly = getPaseoBrowserProfileSessions(sessions, directories, {
      hostPartitions,
      slug: "work",
    });

    expect(all.map((session) => session.partition)).toEqual([
      "persist:paseo-browser",
      namedPartition,
      "persist:paseo-browser-1700000000000-abcd",
      defaultHostPartition,
      workHostPartition,
      "persist:live-work",
    ]);
    expect(workOnly.map((session) => session.partition)).toEqual([
      namedPartition,
      workHostPartition,
    ]);
    expect(partitions).toEqual([
      "persist:paseo-browser",
      namedPartition,
      "persist:paseo-browser-1700000000000-abcd",
      defaultHostPartition,
      workHostPartition,
      namedPartition,
      workHostPartition,
    ]);
  });

  it("prunes orphaned named partitions and only opens legacy cleanup for on-disk ids", async () => {
    const userData = await temporaryDirectory();
    const active = getBrowserPartition({ kind: "local" }, "active");
    const orphan = getBrowserPartition({ kind: "local" }, "orphan");
    const hostOrphan = getBrowserPartition({ kind: "host", serverId: "srv-old" }, "orphan");
    const activeName = await createPartitionDirectory(userData, active);
    await createPartitionDirectory(userData, orphan);
    const hostOrphanName = await createPartitionDirectory(userData, hostOrphan);
    await createPartitionDirectory(userData, "persist:paseo-browser-1700000000000-abcd");

    const removed = await pruneOrphanedBrowserProfilePartitions(userData, new Set(["active"]));

    expect(removed).toEqual(["orphan"]);
    expect((await listBrowserPartitionDirectories(userData)).sort()).toEqual(
      [activeName, "paseo-browser-1700000000000-abcd"].sort(),
    );
    expect(await readdir(path.join(userData, "Partitions"))).not.toContain(hostOrphanName);
    await expect(
      deleteBrowserProfilePartitionDirectories(userData, "invalid slug"),
    ).rejects.toThrow("Cannot delete browser profile partitions for slug: invalid slug");
    expect(
      getLegacyPaseoBrowserProfileSession(
        { fromPartition: (partition) => new LaneProfileSession(partition) },
        "1700000000000-abcd",
        ["paseo-browser-1700000000000-abcd"],
      ),
    ).toEqual({
      partition: "persist:paseo-browser-1700000000000-abcd",
    });
  });

  it("keeps catalog rename stable, retires removed slugs in-process, and reuses them after restart", async () => {
    const userData = await temporaryDirectory();
    const catalog = createBrowserProfileCatalog(userData);
    const created = await catalog.create({ name: "Work", color: "emerald" });
    if (!created.ok) throw new Error(`create failed: ${created.code}`);

    await expect(
      catalog.rename({ slug: created.profile.slug, name: "Staging", color: "orange" }),
    ).resolves.toEqual({
      ok: true,
      profile: { slug: "work", name: "Staging", color: "orange" },
    });
    await expect(catalog.remove({ slug: "work" })).resolves.toEqual({ ok: true });
    const recreated = await catalog.create({ name: "Work" });
    if (!recreated.ok) throw new Error(`recreate failed: ${recreated.code}`);
    expect(recreated.profile.slug).toBe("work-2");

    const restartedCatalog = createBrowserProfileCatalog(userData);
    const afterRestart = await restartedCatalog.create({ name: "Another profile" });
    if (!afterRestart.ok) throw new Error(`restart create failed: ${afterRestart.code}`);
    expect(afterRestart.profile.slug).toBe("another-profile");
    expect(await restartedCatalog.list()).toEqual([recreated.profile, afterRestart.profile]);
  });
});
