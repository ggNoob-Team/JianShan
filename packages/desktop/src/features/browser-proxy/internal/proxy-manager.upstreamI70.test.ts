import { describe, expect, it } from "vitest";
import { createBrowserProxyManager } from "./proxy-manager.js";
import type { BrowserProxySessionLike } from "./proxy-manager.js";

function session(): BrowserProxySessionLike {
  return {
    setProxy: async () => {},
    closeAllConnections: async () => {},
    resolveProxy: async () => "DIRECT",
  };
}

describe("browser proxy manager upstream behavior", () => {
  it("records ticket failures, allows a retry, and releases the failed route", async () => {
    let ticketAttempts = 0;
    const statuses: string[] = [];
    const manager = createBrowserProxyManager({
      requestTicket: async () => {
        ticketAttempts += 1;
        throw new Error(ticketAttempts === 1 ? "ticket expired" : "ticket still unavailable");
      },
      getSessionForPartition: () => session(),
      verifySocketOwner: async () => true,
      onStatusChange: (status) => statuses.push(status.status),
    });

    const first = await manager.ensureHostProxy({
      serverId: "server-a",
      target: "http://example.test:6767",
      profileSlug: "default",
    });
    const second = await manager.ensureHostProxy({
      serverId: "server-a",
      target: "http://example.test:6767",
      profileSlug: "default",
      forceReconnect: true,
    });

    expect(first).toEqual({
      serverId: "server-a",
      profilePartitions: {},
      status: "error",
      error: "ticket expired",
      socksPort: null,
    });
    expect(second).toEqual({
      serverId: "server-a",
      profilePartitions: {},
      status: "error",
      error: "ticket still unavailable",
      socksPort: null,
    });
    expect(ticketAttempts).toBe(2);
    expect(statuses).toEqual(["connecting", "error", "connecting", "error"]);

    await manager.releaseHostProxy("server-a");
    expect(manager.getHostProxyStatus("server-a")).toBeNull();
    await manager.disposeAll();
  });

  it("rejects blank hosts without creating a route and remains disposable", async () => {
    let ticketCalls = 0;
    const manager = createBrowserProxyManager({
      requestTicket: async () => {
        ticketCalls += 1;
        return "ticket";
      },
      getSessionForPartition: () => session(),
      verifySocketOwner: async () => true,
    });

    await expect(
      manager.ensureHostProxy({ serverId: "  ", target: "http://example.test:6767" }),
    ).rejects.toThrow("Host serverId is required");
    expect(ticketCalls).toBe(0);
    expect(manager.listKnownPartitions()).toEqual([]);
    await manager.disposeAll();
  });
});
