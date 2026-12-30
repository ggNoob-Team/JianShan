import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createTempDir } from "../../test-utils/temp-dir.js";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { describe, expect, test } from "vitest";
import { ConnectedHostSession, ConnectedHosts } from "./index.js";
import { SessionDelivery } from "../session/owned-subscriptions/index.js";

async function createHome(): Promise<string> {
  const home = await createTempDir("paseo-connected-hosts-lanex70g-");
  await writeFile(
    path.join(home, "hosts.json"),
    JSON.stringify([
      {
        registrationId: "hst_local",
        serverId: "srv_local",
        connection: "ws://127.0.0.1:1",
        label: "Shared laptop",
        metadata: { autoRegistered: "local", onlySameUser: "true" },
        source: { id: "source-local", key: "local-key" },
        enabled: false,
        status: "disabled",
        targetDescription: "127.0.0.1:1",
        lastOnlineAt: null,
        nextRetryAt: null,
        error: null,
        sharedClientName: "Alice",
      },
      {
        registrationId: "hst_private",
        serverId: "srv_private",
        connection: "ws://127.0.0.1:2",
        label: "Private host",
        metadata: {},
        source: { id: "source-private", key: "private-key" },
        enabled: false,
        status: "disabled",
        targetDescription: "127.0.0.1:2",
        lastOnlineAt: null,
        nextRetryAt: null,
        error: null,
      },
    ]),
  );
  return home;
}

describe("connected-hosts routing, permission and cleanup behavior", () => {
  test("projects same-user sharing, persists remarks, and restores them for the next registry", async () => {
    const home = await createHome();
    const hosts = new ConnectedHosts({ home, self: { serverId: "srv_self", label: "Self" } });
    try {
      await expect(hosts.sharedDevices("Alice")).resolves.toEqual([
        expect.objectContaining({
          registrationId: "hst_local",
          sameUserOnly: true,
          allowed: true,
          online: false,
          status: "disabled",
          remark: null,
        }),
      ]);
      await expect(hosts.sharedDevices("Bob")).resolves.toEqual([
        expect.objectContaining({ registrationId: "hst_local", allowed: false }),
      ]);
      await expect(hosts.sharedDevices()).resolves.toEqual([
        expect.objectContaining({ registrationId: "hst_local", allowed: false }),
      ]);

      await expect(
        hosts.setDeviceRemark("hst_local", "  Alice laptop  ", {
          sourceId: "source-local",
          manageSources: true,
        }),
      ).resolves.toEqual({ registrationId: "hst_local", remark: "Alice laptop" });
      await expect(
        hosts.setDeviceRemark("hst_private", "not allowed", {
          sourceId: "source-private",
          manageSources: true,
        }),
      ).rejects.toMatchObject({ code: "host_unknown" });
    } finally {
      await hosts.close();
    }

    const remarks = JSON.parse(
      await readFile(path.join(home, "device-remarks.json"), "utf8"),
    ) as Record<string, string>;
    expect(remarks).toEqual({ "local-key": "Alice laptop" });

    const restored = new ConnectedHosts({ home, self: { serverId: "srv_self", label: "Self" } });
    try {
      await expect(restored.listDevices(new Map())).resolves.toEqual([
        expect.objectContaining({
          registrationId: "hst_local",
          name: "Shared laptop",
          status: "disabled",
          activityKnown: false,
          activeAgentCount: 0,
          activeControlSessionCount: 0,
          remark: "Alice laptop",
        }),
      ]);
    } finally {
      await restored.close();
    }
  });

  test("returns protocol errors for one-hop routing and unknown routes without leaking route state", async () => {
    const home = await createHome();
    const hosts = new ConnectedHosts({ home, self: { serverId: "srv_self", label: "Self" } });
    const source = {};
    const emitted: SessionOutboundMessage[] = [];
    const delivery = new SessionDelivery(() => {});
    delivery.attach(source, true);
    const session = new ConnectedHostSession(
      hosts,
      delivery,
      { sourceId: "source-local", manageSources: false },
      () => [],
      (message) => {
        emitted.push(message);
      },
      () => true,
      "origin-session",
      () => 0,
      () => new Map(),
    );

    try {
      const open = {
        type: "hosts.route.open.request" as const,
        requestId: "nested-route",
        serverId: "srv_local",
        scopeId: "scope-1",
      };
      await delivery.request(source, open, () => session.dispatch(open) ?? Promise.resolve());
      expect(emitted).toEqual([
        {
          type: "rpc_error",
          payload: {
            requestId: "nested-route",
            requestType: "hosts.route.open.request",
            code: "unsupported_capability",
            error:
              "Connected hosts support one hop. Connect to the managing daemon to select a host.",
          },
        },
      ]);

      emitted.length = 0;
      const frame = {
        type: "hosts.route.frame.request" as const,
        routeId: "missing-route",
        data: "frame",
        binary: false as const,
      };
      await delivery.request(source, frame, () => session.dispatch(frame) ?? Promise.resolve());
      expect(emitted).toEqual([]);
    } finally {
      await delivery.close();
      await hosts.close();
    }
  });
});
