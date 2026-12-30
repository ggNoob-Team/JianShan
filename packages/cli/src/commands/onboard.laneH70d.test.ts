import { describe, expect, it } from "vitest";
import { onboardCommand, runOnboard } from "./onboard.js";

const endpointTarget = { kind: "endpoint" as const, host: "remote.test:6767" };

describe("onboard CLI offline boundaries", () => {
  it("registers only local-home onboarding options at the real CLI entry", () => {
    const command = onboardCommand();
    expect(command.name()).toBe("onboard");
    expect(command.options.map((option) => option.long)).toContain("--home");
    expect(command.options.map((option) => option.long)).toContain("--listen");
    expect(command.options.map((option) => option.long)).toContain("--voice");
  });

  it("rejects an endpoint before touching daemon state or the user's home", async () => {
    await expect(
      runOnboard({ daemonTarget: endpointTarget, timeout: "1", voice: "disable" }),
    ).rejects.toThrow("Onboarding requires a local home");
  });
});
