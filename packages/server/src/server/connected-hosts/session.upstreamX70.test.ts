import { afterEach, describe, expect, test } from "vitest";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { SessionDelivery } from "../session/owned-subscriptions/index.js";
import { ConnectedHostSession } from "./session.js";

interface RouteControl {
  frame: (data: string | Uint8Array) => void | Promise<void>;
  close(): void;
}

function createHosts(routes: Map<string, RouteControl>) {
  return {
    listFor: async () => ({ self: { serverId: "self", label: "Self" }, hosts: [] }),
    listDevices: async () => [],
    setDeviceRemark: async () => ({ registrationId: "unused", remark: null }),
    observe: () => () => undefined,
    add: async () => {
      throw new Error("unused");
    },
    update: async () => {
      throw new Error("unused");
    },
    remove: async () => undefined,
    openRoute: async (input: {
      scopeId: string;
      frame: RouteControl["frame"];
      ended: (code: string, message: string) => void;
    }) => {
      routes.set(input.scopeId, {
        frame: input.frame,
        close: () => input.ended("host_offline", "closed"),
      });
      return { send: () => undefined, close: () => undefined };
    },
  };
}

describe("ConnectedHostSession source and route isolation", () => {
  const deliveries: SessionDelivery[] = [];
  afterEach(async () => {
    await Promise.all(deliveries.splice(0).map((delivery) => delivery.close()));
  });

  test("keeps concurrent route subscriptions isolated by source and scope", async () => {
    const routes = new Map<string, RouteControl>();
    const delivery = new SessionDelivery((_source, message) => {
      emitted.push(message);
    });
    deliveries.push(delivery);
    const emitted: SessionOutboundMessage[] = [];
    const sourceA = {};
    const sourceB = {};
    delivery.attach(sourceA, true);
    delivery.attach(sourceB, true);
    const session = new ConnectedHostSession(
      createHosts(routes),
      delivery,
      { sourceId: "source-a", manageSources: false },
      () => [],
      (message) => {
        emitted.push(message);
      },
      () => false,
      "origin",
      () => 0,
      () => new Map(),
    );
    const open = (requestId: string, scopeId: string) => ({
      type: "hosts.route.open.request" as const,
      requestId,
      serverId: "remote",
      scopeId,
    });
    await Promise.all([
      delivery.request(
        sourceA,
        open("open-a", "scope-a"),
        () => session.dispatch(open("open-a", "scope-a"))!,
      ),
      delivery.request(
        sourceB,
        open("open-b", "scope-b"),
        () => session.dispatch(open("open-b", "scope-b"))!,
      ),
    ]);
    expect(emitted.filter((message) => message.type === "hosts.route.open.response")).toHaveLength(
      2,
    );
    await routes.get("scope-a")!.frame("from-a");
    await routes.get("scope-b")!.frame("from-b");
    const frames = emitted.filter((message) => message.type === "hosts.route.frame");
    expect(frames).toHaveLength(2);
    expect(frames.map((message) => message.payload.data)).toEqual(["from-a", "from-b"]);
    expect(frames.every((message) => message.payload.binary === false)).toBe(true);
  });

  test("revoke releases routes, rejects late source frames, and leaves no route output", async () => {
    const routes = new Map<string, RouteControl>();
    const emitted: SessionOutboundMessage[] = [];
    const source = {};
    const delivery = new SessionDelivery((_source, message) => {
      emitted.push(message);
    });
    deliveries.push(delivery);
    delivery.attach(source, true);
    const session = new ConnectedHostSession(
      createHosts(routes),
      delivery,
      { sourceId: "source-a", manageSources: false },
      () => [],
      (message) => {
        emitted.push(message);
      },
      () => false,
      "origin",
      () => 0,
      () => new Map(),
    );
    const request = {
      type: "hosts.route.open.request" as const,
      requestId: "open",
      serverId: "remote",
      scopeId: "scope",
    };
    await delivery.request(source, request, () => session.dispatch(request)!);
    session.revoke();
    await expect(routes.get("scope")!.frame("late")).rejects.toThrow(
      "Subscription source is closed",
    );
    expect(emitted.filter((message) => message.type === "hosts.route.closed")).toHaveLength(1);
    expect(emitted.filter((message) => message.type === "hosts.route.frame")).toEqual([]);
  });
});
