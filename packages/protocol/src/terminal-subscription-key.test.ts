import { describe, expect, it } from "vitest";
import { terminalSubscriptionKey } from "./terminal-subscription-key.js";

describe("terminalSubscriptionKey", () => {
  it("keys legacy subscriptions by cwd", () => {
    expect(terminalSubscriptionKey("/workspace/project", undefined)).toBe("/workspace/project");
  });

  it("scopes a subscription by workspace and cwd", () => {
    expect(terminalSubscriptionKey("/workspace/project", "wks_ab12")).toBe(
      "wks_ab12::/workspace/project",
    );
    expect(terminalSubscriptionKey("/workspace/project", "wks_cd34")).not.toBe(
      terminalSubscriptionKey("/workspace/project", "wks_ab12"),
    );
  });

  it("does not rewrite the cwd component", () => {
    expect(terminalSubscriptionKey("C:\\repo::nested", "wks_ab12")).toBe(
      "wks_ab12::C:\\repo::nested",
    );
  });
});
