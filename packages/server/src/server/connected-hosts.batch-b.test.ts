import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createTempDir } from "../test-utils/temp-dir.js";
import { describe, expect, test } from "vitest";
import { ConnectedHosts } from "./connected-hosts/index.js";

async function createHostsHome(): Promise<string> {
  const home = await createTempDir("paseo-connected-hosts-batch-b-");
  await writeFile(
    path.join(home, "hosts.json"),
    JSON.stringify([
      {
        registrationId: "hst_device",
        serverId: "srv_device",
        connection: "ws://127.0.0.1:6767",
        label: "Development Mac",
        metadata: { autoRegistered: "local", onlySameUser: "false" },
        source: { id: "source-device", key: "device-key" },
        enabled: false,
        status: "disabled",
        targetDescription: "127.0.0.1:6767",
        lastOnlineAt: null,
        nextRetryAt: null,
        error: null,
      },
      {
        registrationId: "hst_other",
        serverId: "srv_other",
        connection: "ws://127.0.0.1:6768",
        label: "Other Host",
        metadata: {},
        source: { id: "source-other", key: "other-key" },
        enabled: false,
        status: "disabled",
        targetDescription: "127.0.0.1:6768",
        lastOnlineAt: null,
        nextRetryAt: null,
        error: null,
      },
    ]),
  );
  return home;
}

describe("connected host persistence helpers", () => {
  test("persists device remarks and exposes disabled shared devices without connecting", async () => {
    const home = await createHostsHome();
    const hosts = new ConnectedHosts({ home, self: { serverId: "srv_self", label: "Self" } });
    try {
      const actor = { sourceId: "source-device", manageSources: true };
      await expect(hosts.setDeviceRemark("hst_device", "  Office Mac  ", actor)).resolves.toEqual({
        registrationId: "hst_device",
        remark: "Office Mac",
      });
      expect(JSON.parse(await readFile(path.join(home, "device-remarks.json"), "utf8"))).toEqual({
        "device-key": "Office Mac",
      });
      await expect(hosts.listDevices(new Map())).resolves.toEqual([
        expect.objectContaining({
          registrationId: "hst_device",
          name: "Development Mac",
          status: "disabled",
          activityKnown: false,
          activeAgentCount: 0,
          activeControlSessionCount: 0,
          remark: "Office Mac",
        }),
      ]);
    } finally {
      await hosts.close();
    }
  });

  test("filters visible hosts by source and rejects unauthorized remark edits", async () => {
    const home = await createHostsHome();
    const hosts = new ConnectedHosts({ home, self: { serverId: "srv_self", label: "Self" } });
    try {
      await expect(
        hosts.setDeviceRemark("hst_device", "Nope", {
          sourceId: "source-device",
          manageSources: false,
        }),
      ).rejects.toMatchObject({ code: "permission_denied" });
      await expect(
        hosts.listFor({
          sourceId: "source-device",
          manageSources: false,
          originServerId: "srv_other",
        }),
      ).resolves.toEqual({
        self: { serverId: "srv_self", label: "Self" },
        hosts: [expect.objectContaining({ registrationId: "hst_device" })],
        current: { serverId: "srv_other", registrationId: null, label: null },
      });
    } finally {
      await hosts.close();
    }
  });
});
