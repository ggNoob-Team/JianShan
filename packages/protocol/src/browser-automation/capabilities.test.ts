import { describe, expect, it } from "vitest";
import { BrowserAutomationHostCapabilitySchema } from "./capabilities.js";

describe("BrowserAutomationHostCapabilitySchema", () => {
  it("filters unknown commands, removes duplicates, and applies the host-kind default", () => {
    expect(
      BrowserAutomationHostCapabilitySchema.parse({
        supportedCommands: ["snapshot", "unknown", "snapshot", "click"],
      }),
    ).toEqual({
      supportedCommands: ["snapshot", "click"],
      hostKind: "browser host",
    });
  });

  it("preserves a custom host kind and passthrough metadata", () => {
    expect(
      BrowserAutomationHostCapabilitySchema.parse({
        supportedCommands: ["list_tabs"],
        hostKind: "Playwright",
        browserId: "browser-1",
      }),
    ).toEqual({
      supportedCommands: ["list_tabs"],
      hostKind: "Playwright",
      browserId: "browser-1",
    });
  });

  it("requires at least one known command after filtering", () => {
    expect(
      BrowserAutomationHostCapabilitySchema.safeParse({
        supportedCommands: ["unknown", "also_unknown"],
      }).success,
    ).toBe(false);
    expect(BrowserAutomationHostCapabilitySchema.safeParse({ supportedCommands: [] }).success).toBe(
      false,
    );
    expect(
      BrowserAutomationHostCapabilitySchema.safeParse({
        supportedCommands: ["snapshot"],
        hostKind: "",
      }).success,
    ).toBe(false);
  });
});
