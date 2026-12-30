import { describe, expect, it } from "vitest";
import { CliLoginFlow } from "./login-flow.js";

describe("Hub login flow recovery", () => {
  it("returns durable credentials after retry-later and slow-down polling", async () => {
    let now = Date.parse("2026-12-30T00:00:00.000Z");
    const waits: number[] = [];
    const outcomes = [
      { status: "retry_later" as const },
      { status: "slow_down" as const, interval: 4 },
      {
        status: "authorized" as const,
        credential: "durable-secret",
        interval: 4,
        organizationId: "org-1",
      },
    ];
    let index = 0;
    const flow = new CliLoginFlow({
      hub: {
        startCliAuthorization: async () => ({
          deviceCode: "device-code-with-more-than-thirty-two-characters",
          userCode: "ABCD-EFGH",
          verificationUri: "https://hub.test/login",
          verificationUriComplete: "https://hub.test/login?code=ABCD-EFGH",
          expiresAt: "2026-12-30T00:01:00.000Z",
          interval: 2,
        }),
        pollCliAuthorization: async () => outcomes[index++]!,
      },
      waiter: {
        wait: async (milliseconds) => {
          waits.push(milliseconds);
          now += milliseconds;
        },
        now: () => now,
      },
      browser: { open: async () => undefined },
      instructions: () => undefined,
      openBrowser: false,
    });

    await expect(flow.authorize("https://hub.test")).resolves.toBe("durable-secret");
    expect(waits).toEqual([2000, 2000, 4000]);
  });

  it.each([
    ["denied", "Hub CLI login was denied"],
    ["expired", "Hub CLI login expired"],
    ["disclosed", "Hub CLI login was already completed"],
  ] as const)("surfaces terminal %s outcomes without retrying", async (status, message) => {
    const flow = new CliLoginFlow({
      hub: {
        startCliAuthorization: async () => ({
          deviceCode: "device-code-with-more-than-thirty-two-characters",
          userCode: "ABCD-EFGH",
          verificationUri: "https://hub.test/login",
          verificationUriComplete: "https://hub.test/login?code=ABCD-EFGH",
          expiresAt: "2026-12-30T00:01:00.000Z",
          interval: 1,
        }),
        pollCliAuthorization: async () => ({ status, interval: 1 }),
      },
      waiter: { wait: async () => undefined, now: () => Date.parse("2026-12-30T00:00:00.000Z") },
      browser: { open: async () => undefined },
      instructions: () => undefined,
      openBrowser: false,
    });

    await expect(flow.authorize("https://hub.test")).rejects.toThrow(message);
  });
});
