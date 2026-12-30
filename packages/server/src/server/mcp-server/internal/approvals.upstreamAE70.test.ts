import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { Approvals } from "./approvals.js";
import type { AuthorizationRequest } from "./oauth.js";

const request = (codeChallenge: string, state: string): AuthorizationRequest => ({
  client: {
    clientId: "shared-client",
    name: "Approval Test",
    redirectUris: ["https://app.example/cb"],
  },
  redirectUri: "https://app.example/cb",
  codeChallenge,
  state,
  resource: "http://127.0.0.1:6770/mcp",
  issuer: "http://127.0.0.1:6770",
});

describe("Approvals upstream lifecycle", () => {
  let nowMs: number;
  let approvals: Approvals;

  beforeEach(() => {
    nowMs = Date.parse("2026-12-29T00:00:00.000Z");
    approvals = new Approvals(() => new Date(nowMs));
  });

  afterEach(() => {
    approvals.clear();
  });

  test("keeps browser sessions isolated across decisions and completion", () => {
    const first = approvals.open(request("a".repeat(43), "first"));
    const second = approvals.open(request("b".repeat(43), "second"));

    expect(
      approvals.decide(first.approval.id, { kind: "approve", permissions: ["daemon.read"] }),
    ).toBe(true);
    expect(approvals.find(first.browserKey)?.outcome).toEqual({
      state: "approved",
      permissions: ["daemon.read"],
    });
    expect(approvals.find(second.browserKey)?.outcome).toEqual({ state: "pending" });

    approvals.finish(first.browserKey);
    expect(approvals.find(first.browserKey)).toBeNull();
    expect(approvals.find(second.browserKey)?.outcome).toEqual({ state: "pending" });
    expect(approvals.list().map((entry) => entry.id)).toEqual([second.approval.id]);
  });

  test("reclaims an expired waiting slot before enforcing the capacity limit", () => {
    const expired = approvals.open(request("expired".repeat(6).concat("x"), "expired"));
    for (let index = 1; index < 20; index += 1) {
      approvals.open(request(String(index).padStart(43, "x"), `waiting-${index}`));
    }

    nowMs += 3 * 60_000;
    expect(approvals.find(expired.browserKey)).toBeNull();

    const replacement = approvals.open(request("replacement".repeat(4).concat("x"), "replacement"));
    expect(approvals.find(replacement.browserKey)?.approval.id).toBe(replacement.approval.id);
  });

  test("rejects repeated decisions without changing the first outcome", () => {
    const approved = approvals.open(request("approved".repeat(4).concat("a"), "approved"));
    expect(
      approvals.decide(approved.approval.id, { kind: "approve", permissions: ["workspace.read"] }),
    ).toBe(true);
    expect(approvals.decide(approved.approval.id, { kind: "deny" })).toBe(false);
    expect(
      approvals.decide(approved.approval.id, { kind: "approve", permissions: ["daemon.read"] }),
    ).toBe(false);
    expect(approvals.find(approved.browserKey)?.outcome).toEqual({
      state: "approved",
      permissions: ["workspace.read"],
    });

    const denied = approvals.open(request("denied".repeat(4).concat("b"), "denied"));
    expect(approvals.decide(denied.approval.id, { kind: "deny" })).toBe(true);
    expect(
      approvals.decide(denied.approval.id, { kind: "approve", permissions: ["daemon.read"] }),
    ).toBe(false);
    expect(approvals.find(denied.browserKey)?.outcome).toEqual({ state: "denied" });
  });

  test("clear removes pending sessions and approval codes together", () => {
    const waiting = approvals.open(request("waiting".repeat(4).concat("a"), "waiting"));
    const code = approvals.createCode(["daemon.read"]);

    approvals.clear();

    expect(approvals.find(waiting.browserKey)).toBeNull();
    expect(approvals.list()).toEqual([]);
    expect(
      approvals.redeemCode(request("other".repeat(4).concat("b"), "other"), code.code),
    ).toBeNull();

    const fresh = approvals.open(request("fresh".repeat(4).concat("c"), "fresh"));
    expect(approvals.find(fresh.browserKey)?.outcome).toEqual({ state: "pending" });
  });
});
