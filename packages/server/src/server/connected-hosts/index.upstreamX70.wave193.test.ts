import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createTempDir } from "../../test-utils/temp-dir.js";
import { describe, expect, test } from "vitest";
import { ConnectedHosts } from "./index.js";

const owner = { sourceId: "source-owner", manageSources: false };

async function readRows(home: string) {
  return JSON.parse(await readFile(path.join(home, "hosts.json"), "utf8")) as Array<
    Record<string, unknown>
  >;
}

describe("ConnectedHosts persistence and source association", () => {
  test("persists a disabled registration and reconstructs its source association", async () => {
    const home = await createTempDir("paseo-connected-hosts-wave193-");
    const first = new ConnectedHosts({ home, self: { serverId: "self", label: "Self" } });
    const added = await first.add(
      {
        connection: "ws://127.0.0.1:9",
        label: "Offline device",
        metadata: { team: "infra" },
        sourceKey: "stable-owner",
      },
      owner,
    );
    await first.update(added.registrationId, { enabled: false }, owner);
    await first.close();

    const rows = await readRows(home);
    expect(rows).toEqual([
      expect.objectContaining({
        registrationId: added.registrationId,
        enabled: false,
        status: "disabled",
        source: { id: "source-owner", key: "stable-owner" },
        metadata: { team: "infra" },
      }),
    ]);

    const reopened = new ConnectedHosts({ home, self: { serverId: "self", label: "Self" } });
    try {
      expect(await reopened.listFor(owner)).toMatchObject({
        hosts: [
          expect.objectContaining({
            registrationId: added.registrationId,
            enabled: false,
            status: "disabled",
            source: { id: "source-owner", key: "stable-owner" },
          }),
        ],
      });
      await expect(
        reopened.remove(added.registrationId, {
          sourceId: "different-source",
          manageSources: false,
        }),
      ).rejects.toMatchObject({ code: "permission_denied" });
    } finally {
      await reopened.close();
    }
  });

  test("updates local-sharing policy while preserving the originating source and same-user binding", async () => {
    const home = await createTempDir("paseo-connected-hosts-policy-wave193-");
    await writeFile(
      path.join(home, "hosts.json"),
      JSON.stringify([
        {
          registrationId: "hst_shared",
          serverId: "remote-shared",
          connection: "ws://127.0.0.1:10",
          label: "Shared",
          metadata: { autoRegistered: "local", onlySameUser: "true" },
          source: { id: "source-owner", key: "shared-key" },
          sharedClientName: "Alice",
          enabled: false,
          status: "disabled",
          targetDescription: "127.0.0.1:10",
          lastOnlineAt: null,
          nextRetryAt: null,
          error: null,
        },
      ]),
    );
    const hosts = new ConnectedHosts({ home, self: { serverId: "self", label: "Self" } });
    try {
      await expect(hosts.sharedDevices("Alice")).resolves.toEqual([
        expect.objectContaining({
          registrationId: "hst_shared",
          allowed: true,
          sameUserOnly: true,
        }),
      ]);
      await expect(hosts.sharedDevices("Bob")).resolves.toEqual([
        expect.objectContaining({
          registrationId: "hst_shared",
          allowed: false,
          sameUserOnly: true,
        }),
      ]);
      await hosts.update(
        "hst_shared",
        { metadata: { autoRegistered: "local", onlySameUser: "false" } },
        { sourceId: "source-owner", manageSources: false, clientName: "Alice" },
      );
      await expect(hosts.sharedDevices("Bob")).resolves.toEqual([
        expect.objectContaining({
          registrationId: "hst_shared",
          allowed: true,
          sameUserOnly: false,
        }),
      ]);
      expect((await hosts.listAll()).hosts[0]).toMatchObject({
        source: { id: "source-owner", key: "shared-key" },
        metadata: { autoRegistered: "local", onlySameUser: "false" },
      });
    } finally {
      await hosts.close();
    }
  });
});
