import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createTempDir } from "../../test-utils/temp-dir.js";
import { describe, expect, test } from "vitest";
import { ConnectedHosts } from "./index.js";

async function createHome() {
  const home = await createTempDir("paseo-connected-hosts-wave201-");
  await writeFile(
    path.join(home, "hosts.json"),
    JSON.stringify([
      {
        registrationId: "hst_disabled",
        serverId: "remote-disabled",
        connection: "ws://127.0.0.1:9",
        label: "Disabled",
        metadata: {},
        source: { id: "source-owner", key: "stable" },
        enabled: false,
        status: "disabled",
        targetDescription: "127.0.0.1:9",
        lastOnlineAt: null,
        nextRetryAt: null,
        error: null,
      },
      {
        registrationId: "hst_shared",
        serverId: "remote-shared",
        connection: "ws://127.0.0.1:10",
        label: "Shared",
        metadata: { autoRegistered: "local", onlySameUser: "true" },
        source: { id: "source-owner", key: "shared" },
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
  return home;
}

describe("ConnectedHosts upstream connection-state contracts", () => {
  test("replaceIdentity clears the pinned identity and retry failure while preserving source ownership", async () => {
    const home = await createHome();
    const hosts = new ConnectedHosts({ home, self: { serverId: "self", label: "Self" } });
    try {
      const updated = await hosts.update(
        "hst_disabled",
        {
          connection: "ws://127.0.0.1:11",
          replaceIdentity: true,
          enabled: false,
        },
        { sourceId: "source-owner", manageSources: false },
      );
      expect(updated).toMatchObject({
        registrationId: "hst_disabled",
        serverId: null,
        enabled: false,
        status: "disabled",
        source: { id: "source-owner", key: "stable" },
        error: null,
        nextRetryAt: null,
        targetDescription: "ws://127.0.0.1:11",
      });
      expect(JSON.parse(await readFile(path.join(home, "hosts.json"), "utf8"))[0]).toMatchObject({
        serverId: null,
        connection: "ws://127.0.0.1:11",
      });
    } finally {
      await hosts.close();
    }
  });

  test("rejects route access before any transport is opened", async () => {
    const home = await createHome();
    const hosts = new ConnectedHosts({ home, self: { serverId: "self", label: "Self" } });
    const input = {
      serverId: "remote-disabled",
      scopeId: "scope",
      sourceId: "source-owner",
      manageSources: false,
      originSessionId: "origin",
      permissions: [],
      signal: new AbortController().signal,
      frame: () => undefined,
      ended: () => undefined,
    };
    try {
      await expect(hosts.openRoute(input)).rejects.toMatchObject({ code: "host_disabled" });
      await expect(hosts.openRoute({ ...input, serverId: "unknown" })).rejects.toMatchObject({
        code: "host_unknown",
      });
      await expect(hosts.openRoute({ ...input, sourceId: "other-source" })).rejects.toMatchObject({
        code: "host_unknown",
      });
    } finally {
      await hosts.close();
    }
  });

  test("same-user sharing remains source-scoped across visibility and device projections", async () => {
    const home = await createHome();
    const hosts = new ConnectedHosts({ home, self: { serverId: "self", label: "Self" } });
    try {
      expect(
        (await hosts.listFor({ sourceId: "source-owner", manageSources: false })).hosts,
      ).toHaveLength(2);
      expect(
        (await hosts.listFor({ sourceId: "other-source", manageSources: false })).hosts,
      ).toEqual([]);
      await expect(hosts.sharedDevices("Alice")).resolves.toEqual([
        expect.objectContaining({ serverId: "remote-shared", allowed: true, sameUserOnly: true }),
      ]);
      await expect(hosts.sharedDevices("Bob")).resolves.toEqual([
        expect.objectContaining({ serverId: "remote-shared", allowed: false, sameUserOnly: true }),
      ]);
      await expect(hosts.listDevices(new Map())).resolves.toEqual([
        expect.objectContaining({
          registrationId: "hst_shared",
          activityKnown: false,
          status: "disabled",
        }),
      ]);
    } finally {
      await hosts.close();
    }
  });
});
