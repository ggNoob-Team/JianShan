import { describe, expect, it } from "vitest";
import { decisionLabelKey, decisionTone, splitSvgLines } from "./model";

describe("dream evolution display workflow", () => {
  it("maps supported decisions to stable labels and tones", () => {
    expect(decisionLabelKey("deliver")).toBe("dreamEvolution.decision.deliver");
    expect(decisionTone("deliver")).toBe("success");
    expect(decisionLabelKey("request_human")).toBe("dreamEvolution.decision.requestHuman");
    expect(decisionTone("request_human")).toBe("warning");
  });

  it("keeps unknown decisions visible with a muted tone and no translation key", () => {
    expect(decisionLabelKey("provider_specific_decision")).toBeNull();
    expect(decisionTone("provider_specific_decision")).toBe("muted");
  });

  it("wraps mixed-width text without splitting a word when space is available", () => {
    expect(splitSvgLines("  Plan the next release safely  ", 10, 3)).toEqual([
      "Plan the",
      "next",
      "release",
    ]);
    expect(splitSvgLines("中文 roadmap", 8, 2)).toEqual(["中文", "roadmap"]);
  });

  it("returns no lines for empty or unusable layout constraints", () => {
    expect(splitSvgLines("text", 0, 3)).toEqual([]);
    expect(splitSvgLines("text", 5, 0)).toEqual([]);
    expect(splitSvgLines("   ", 5, 3)).toEqual([]);
  });
});
