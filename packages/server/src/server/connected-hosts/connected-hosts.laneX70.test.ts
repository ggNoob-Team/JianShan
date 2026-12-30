import { writeFile } from "node:fs/promises";
import path from "node:path";
import { createTempDir } from "../../test-utils/temp-dir.js";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { describe, expect, test } from "vitest";
import {
  ConnectedHostSession,
  ConnectedHosts,
  DaemonLinkEndpoint,
  VirtualHostSocket,
} from "./index.js";
import { SessionDelivery } from "../session/owned-subscriptions/index.js";

async function createHostsHome(): Promise<string> {
  const home = await createTempDir("paseo-connected-hosts-lane-x70-");
  await writeFile(
    path.join(home, "hosts.json"),
    JSON.stringify([
      {
        registrationId: "hst_alpha",
        serverId: "srv_alpha",
        connection: "ws://127.0.0.1:1",
        label: "Alpha",
        metadata: {},
        source: { id: "source-alpha", key: "alpha-key" },
        enabled: false,
        status: "disabled",
        targetDescription: "127.0.0.1:1",
        lastOnlineAt: null,
        nextRetryAt: null,
        error: null,
      },
      {
        registrationId: "hst_beta",
        serverId: "srv_beta",
        connection: "ws://127.0.0.1:2",
        label: "Beta",
        metadata: {},
        source: { id: "source-beta", key: "beta-key" },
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

describe("connected host state and routing", () => {
  test("routes only changes visible to the observing source and merges the updated host state", async () => {
    const home = await createHostsHome();
    const hosts = new ConnectedHosts({ home, self: { serverId: "srv_self", label: "Self" } });
    const source = {};
    const emitted: SessionOutboundMessage[] = [];
    const delivery = new SessionDelivery((_source, message) => {
      emitted.push(message);
    });
    delivery.attach(source, true);
    const session = new ConnectedHostSession(
      hosts,
      delivery,
      { sourceId: "source-alpha", manageSources: false },
      () => [],
      (message) => {
        emitted.push(message);
      },
      () => false,
      "origin-session",
      () => 0,
      () => new Map(),
    );

    try {
      const list = {
        type: "hosts.list.request" as const,
        requestId: "observe-alpha",
        observe: true,
      };
      await delivery.request(source, list, () => session.dispatch(list) ?? Promise.resolve());
      expect(emitted).toHaveLength(1);
      expect(emitted[0]).toMatchObject({
        type: "hosts.list.response",
        payload: {
          requestId: "observe-alpha",
          directory: {
            self: { serverId: "srv_self", label: "Self" },
            hosts: [expect.objectContaining({ registrationId: "hst_alpha", label: "Alpha" })],
          },
        },
      });

      await hosts.update(
        "hst_alpha",
        { label: "Alpha renamed" },
        {
          sourceId: "source-alpha",
          manageSources: false,
        },
      );
      await hosts.update(
        "hst_beta",
        { label: "Beta renamed" },
        {
          sourceId: "source-beta",
          manageSources: false,
        },
      );
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(emitted).toHaveLength(2);
      expect(emitted[1]).toMatchObject({
        type: "hosts.changed",
        payload: {
          directory: {
            hosts: [
              expect.objectContaining({ registrationId: "hst_alpha", label: "Alpha renamed" }),
            ],
          },
        },
      });
    } finally {
      await delivery.close();
      await hosts.close();
    }
  });

  test("keeps sibling channels isolated while forwarding logical frames through an in-memory link", async () => {
    const source = {};
    const sent: SessionOutboundMessage[] = [];
    const receivedByHost: string[] = [];
    const channels: VirtualHostSocket[] = [];
    const delivery = new SessionDelivery((_socket, message) => {
      sent.push(message);
    });
    delivery.attach(source, true);
    const endpoint = new DaemonLinkEndpoint({
      identity: "physical-source",
      permissions: () => ["daemon.read"],
      routed: () => false,
      bufferedAmount: () => 0,
      delivery,
      admit: async (socket) => {
        channels.push(socket);
        socket.on("message", (data) => receivedByHost.push(String(data)));
      },
    });

    try {
      const open = {
        type: "hosts.link.open.request" as const,
        requestId: "open-alpha",
        channelId: "scope-alpha",
      };
      await delivery.request(source, open, () => endpoint.dispatch(open));
      expect(sent[0]).toMatchObject({ type: "hosts.link.open.response" });
      if (sent[0]?.type !== "hosts.link.open.response") throw new Error("Missing link response");
      const routeId = sent[0].payload.routeId;

      await endpoint.dispatch({
        type: "hosts.route.frame.request",
        routeId,
        data: JSON.stringify({ type: "hello", clientId: "logical-client", auth: "ignored" }),
        binary: false,
      });
      expect(receivedByHost).toHaveLength(1);
      const hello = JSON.parse(receivedByHost[0]!) as {
        type: string;
        routed: boolean;
        clientId: string;
        auth?: string;
      };
      expect(hello).toMatchObject({ type: "hello", routed: true });
      expect(hello.clientId).toMatch(/^link-/);
      expect(hello.auth).toBeUndefined();

      await channels[0]!.send("from-host");
      expect(sent[1]).toEqual({
        type: "hosts.route.frame",
        payload: { subscriptionId: routeId, data: "from-host", binary: false },
      });

      await endpoint.dispatch({
        type: "hosts.route.close.request",
        scopeId: "scope-alpha",
      });
      expect(channels[0]!.readyState).toBe(3);
      expect(sent[2]).toMatchObject({
        type: "hosts.route.closed",
        payload: { subscriptionId: routeId, code: "host_offline" },
      });
    } finally {
      endpoint.close();
      await delivery.close();
    }
  });
});
