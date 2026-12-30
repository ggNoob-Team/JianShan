import { describe, expect, it } from "vitest";
import {
  AGENT_PROVIDER_DEFINITIONS,
  BUILTIN_PROVIDER_IDS,
  getAgentProviderDefinition,
  getModeVisuals,
  getUnattendedModeId,
  isValidAgentProvider,
} from "./provider-manifest.js";

describe("provider manifest helpers", () => {
  it("resolves built-in and development providers", () => {
    expect(getAgentProviderDefinition("codex").id).toBe("codex");
    expect(getAgentProviderDefinition("mock").id).toBe("mock");
    expect(() => getAgentProviderDefinition("missing")).toThrow("Unknown agent provider: missing");
  });

  it("validates provider ids against arrays and generic iterables", () => {
    expect(BUILTIN_PROVIDER_IDS).toContain("codex");
    expect(isValidAgentProvider("codex")).toBe(true);
    expect(isValidAgentProvider("mock")).toBe(false);
    expect(isValidAgentProvider("custom", new Set(["custom", "other"]))).toBe(true);
    expect(isValidAgentProvider("codex", ["custom"])).toBe(false);
  });

  it("finds unattended modes and returns undefined when none exist", () => {
    expect(getUnattendedModeId("codex")).toBe("full-access");
    expect(getUnattendedModeId("copilot")).toBe("allow-all");
    expect(getUnattendedModeId("pi")).toBeUndefined();
    expect(getUnattendedModeId("missing")).toBeUndefined();
  });

  it("returns mode visuals for a known mode only", () => {
    expect(getModeVisuals("codex", "full-access", AGENT_PROVIDER_DEFINITIONS)).toEqual({
      icon: "ShieldOff",
      colorTier: "dangerous",
    });
    expect(getModeVisuals("codex", "missing", AGENT_PROVIDER_DEFINITIONS)).toBeUndefined();
    expect(getModeVisuals("missing", "full-access", AGENT_PROVIDER_DEFINITIONS)).toBeUndefined();
  });
});
