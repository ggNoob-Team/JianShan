import { describe, expect, it } from "vitest";
import type { DaemonPermission } from "../../authorization/index.js";
import { NetworkTunnelTicketStore } from "./ticket-store.js";

describe("NetworkTunnelTicketStore Wave260 memory lifecycle", () => {
  it("preserves a copied identity, expires once, and rejects replay", () => {
    let now = 10_000;
    let sequence = 0;
    const permissions: DaemonPermission[] = ["workspace.read"];
    const store = new NetworkTunnelTicketStore({
      clock: () => now,
      ttlMs: 500,
      generateToken: () => `memory-ticket-${++sequence}`,
    });
    const issued = store.issue({ principalId: "principal-a", permissions, sessionId: "session-a" });
    permissions.push("workspace.write");

    expect(issued).toEqual({ ticket: "memory-ticket-1", expiresAtMs: 10_500 });
    expect(store.size).toBe(1);
    now = 10_499;
    expect(store.redeem(issued.ticket)).toEqual({
      principalId: "principal-a",
      permissions: ["workspace.read"],
      sessionId: "session-a",
    });
    expect(store.size).toBe(0);
    expect(store.redeem(issued.ticket)).toBeNull();
  });

  it("treats the exact TTL boundary as expired while accepting the preceding millisecond", () => {
    let now = 20_000;
    let sequence = 0;
    const store = new NetworkTunnelTicketStore({
      clock: () => now,
      ttlMs: 1_000,
      generateToken: () => `ticket-${++sequence}`,
    });
    const beforeBoundary = store.issue({ principalId: "before", permissions: [] });
    const atBoundary = store.issue({ principalId: "boundary", permissions: [] });

    now = 20_999;
    expect(store.redeem(beforeBoundary.ticket)).not.toBeNull();
    now = 21_000;
    expect(store.redeem(atBoundary.ticket)).toBeNull();
    expect(store.size).toBe(0);
  });

  it("evicts the oldest simultaneously live ticket at capacity, preserves order, and recovers after clear", () => {
    let sequence = 0;
    const store = new NetworkTunnelTicketStore({
      clock: () => 30_000,
      maxTickets: 2,
      generateToken: () => `ticket-${++sequence}`,
    });
    const oldest = store.issue({ principalId: "oldest", permissions: ["workspace.read"] });
    const middle = store.issue({ principalId: "middle", permissions: ["workspace.write"] });
    const newest = store.issue({ principalId: "newest", permissions: ["daemon.read"] });

    expect(store.size).toBe(2);
    expect(store.redeem(oldest.ticket)).toBeNull();
    expect(store.redeem(middle.ticket)).toEqual({
      principalId: "middle",
      permissions: ["workspace.write"],
    });
    expect(store.redeem(newest.ticket)).toEqual({
      principalId: "newest",
      permissions: ["daemon.read"],
    });

    store.clear();
    expect(store.size).toBe(0);
    const restored = store.issue({ principalId: "restored", permissions: ["tunnel.manage"] });
    expect(store.redeem(restored.ticket)).toEqual({
      principalId: "restored",
      permissions: ["tunnel.manage"],
    });
  });

  it("keeps principal and session revocation scopes independent with exact identities", () => {
    let sequence = 0;
    const store = new NetworkTunnelTicketStore({
      generateToken: () => `ticket-${++sequence}`,
      clock: () => 40_000,
    });
    const principalSessionA = store.issue({
      principalId: "p1",
      sessionId: "s1",
      permissions: ["workspace.read"],
    });
    const principalSessionB = store.issue({
      principalId: "p1",
      sessionId: "s2",
      permissions: ["workspace.write"],
    });
    const otherSessionA = store.issue({
      principalId: "p2",
      sessionId: "s1",
      permissions: ["daemon.read"],
    });
    const principalWithoutSession = store.issue({
      principalId: "p1",
      permissions: ["tunnel.manage"],
    });
    const unrelated = store.issue({ principalId: "p2", sessionId: "s3", permissions: [] });

    store.revokeSession("s1");
    expect(store.redeem(principalSessionA.ticket)).toBeNull();
    expect(store.redeem(otherSessionA.ticket)).toBeNull();
    expect(store.redeem(principalSessionB.ticket)).toEqual({
      principalId: "p1",
      permissions: ["workspace.write"],
      sessionId: "s2",
    });
    expect(store.redeem(principalWithoutSession.ticket)).toEqual({
      principalId: "p1",
      permissions: ["tunnel.manage"],
    });
    expect(store.redeem(unrelated.ticket)).toEqual({
      principalId: "p2",
      permissions: [],
      sessionId: "s3",
    });

    const remainingP1 = store.issue({
      principalId: "p1",
      sessionId: "s4",
      permissions: ["workspace.read"],
    });
    const remainingP2 = store.issue({
      principalId: "p2",
      sessionId: "s5",
      permissions: ["workspace.write"],
    });
    store.revokePrincipal("p1");
    expect(store.redeem(remainingP1.ticket)).toBeNull();
    expect(store.redeem(remainingP2.ticket)).toEqual({
      principalId: "p2",
      permissions: ["workspace.write"],
      sessionId: "s5",
    });
    expect(store.size).toBe(0);
  });
});
