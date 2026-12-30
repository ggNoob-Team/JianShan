import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createTempDir } from "../../test-utils/temp-dir.js";
import { describe, expect, test } from "vitest";
import { ConnectedHosts, HostError, type HostActor } from "./index.js";

const actor: HostActor = { sourceId: "source-a", manageSources: false };

async function homeWithDisabledHost(): Promise<string> {
  const home = await createTempDir("paseo-connected-hosts-upstream-x70-");
  await writeFile(
    path.join(home, "hosts.json"),
    JSON.stringify([
      {
        registrationId: "hst_a",
        serverId: "srv_a",
        connection: "ws://127.0.0.1:1",
        label: "A",
        metadata: {},
        source: { id: "source-a", key: "key-a" },
        enabled: false,
        status: "disabled",
        targetDescription: "127.0.0.1:1",
        lastOnlineAt: null,
        nextRetryAt: null,
        error: null,
      },
    ]),
  );
  return home;
}

describe("connected-hosts registration lifecycle", () => {
  test("adds one source registration, deduplicates identical input, and rejects a conflicting reuse", async () => {
    const home = await createTempDir("paseo-connected-hosts-add-x70-");
    const hosts = new ConnectedHosts({ home, self: { serverId: "srv_self", label: "Self" } });
    try {
      const added = await hosts.add(
        { connection: "ws://127.0.0.1:2", label: "Offline", sourceKey: "stable" },
        actor,
      );
      const duplicate = await hosts.add(
        { connection: "ws://127.0.0.1:2", label: "Offline", sourceKey: "stable" },
        actor,
      );
      expect(duplicate.registrationId).toBe(added.registrationId);
      expect((await hosts.listAll()).hosts).toHaveLength(1);
      await expect(
        hosts.add({ connection: "ws://127.0.0.1:3", label: "Changed", sourceKey: "stable" }, actor),
      ).rejects.toMatchObject({ code: "source_conflict" });
      expect(JSON.parse(await readFile(path.join(home, "hosts.json"), "utf8"))).toHaveLength(1);
    } finally {
      await hosts.close();
    }
  });

  test("routes observations by source and releases them during close", async () => {
    const home = await homeWithDisabledHost();
    const hosts = new ConnectedHosts({ home, self: { serverId: "srv_self", label: "Self" } });
    const calls: string[] = [];
    const stop = hosts.observe(actor, () => calls.push("source-a"));
    try {
      await hosts.update("hst_a", { label: "Renamed" }, actor);
      expect(calls).toEqual(["source-a"]);
      stop();
      await hosts.update("hst_a", { label: "Renamed again" }, actor);
      expect(calls).toEqual(["source-a"]);
    } finally {
      await hosts.close();
    }
  });

  test("rejects mutations after shutdown and preserves the saved disabled state", async () => {
    const home = await homeWithDisabledHost();
    const hosts = new ConnectedHosts({ home, self: { serverId: "srv_self", label: "Self" } });
    await hosts.close();
    await expect(hosts.update("hst_a", { label: "late" }, actor)).rejects.toMatchObject({
      code: "host_offline",
    } satisfies Partial<HostError>);
    const persisted = JSON.parse(await readFile(path.join(home, "hosts.json"), "utf8")) as Array<{
      enabled: boolean;
      status: string;
      label: string;
    }>;
    expect(persisted).toEqual([
      expect.objectContaining({ enabled: false, status: "disabled", label: "A" }),
    ]);
  });
});
