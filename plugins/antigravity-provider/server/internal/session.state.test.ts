import { describe, expect, it } from "vitest";
import { antigravityLoadReplayEndsAtResponse, createAntigravityProvider } from "../provider.js";

describe("Antigravity ACP session compatibility state", () => {
  it("uses the ACP replay boundary for restored legacy conversations", () => {
    expect(
      antigravityLoadReplayEndsAtResponse({ name: "Antigravity ACP Server", version: "1.5.14" }),
    ).toBe(false);
    expect(
      antigravityLoadReplayEndsAtResponse({ name: "Antigravity ACP Server", version: "1.5.15" }),
    ).toBe(true);
    expect(
      antigravityLoadReplayEndsAtResponse({
        name: "Antigravity ACP Server",
        version: "1.5.30-beta.1",
      }),
    ).toBe(true);
    expect(
      antigravityLoadReplayEndsAtResponse({ name: "Other ACP Server", version: "9.0.0" }),
    ).toBe(false);
  });

  it("keeps the restored-session provider on the current ACP launch surface", () => {
    const provider = createAntigravityProvider();
    expect(provider.command).toEqual(["agy", "acp"]);
    expect(provider.catalogRefresh).toBe("on_demand");
    expect(provider.docsUrl).toContain("antigravity");
  });
});
