import { describe, expect, it } from "vitest";
import { AgentProfileSchema, AgentSkillSelectionSchema } from "./agent-profile.js";

describe("agent profile schemas", () => {
  it("preserves optional profile settings and passthrough metadata", () => {
    const profile = {
      id: "profile-1",
      name: "Review",
      icon: "shield",
      color: "violet",
      provider: "codex",
      model: "gpt-5",
      modeId: "auto-review",
      thinkingOptionId: "balanced",
      featureValues: { fast_mode: true, service_tier: "flex" },
      notes: "Use for review tasks",
      customMetadata: { team: "platform" },
    };

    expect(AgentProfileSchema.parse(profile)).toEqual(profile);
  });

  it("accepts the minimal profile shape", () => {
    expect(
      AgentProfileSchema.parse({ id: "profile-1", name: "Default", provider: "codex" }),
    ).toEqual({
      id: "profile-1",
      name: "Default",
      provider: "codex",
    });
  });

  it("parses all-skills and custom-skills selections strictly", () => {
    expect(AgentSkillSelectionSchema.parse({ mode: "all" })).toEqual({ mode: "all" });
    expect(AgentSkillSelectionSchema.parse({ mode: "custom", skills: ["lint", "test"] })).toEqual({
      mode: "custom",
      skills: ["lint", "test"],
    });
    expect(AgentSkillSelectionSchema.parse({ mode: "all", skills: [] })).toEqual({ mode: "all" });
    expect(AgentSkillSelectionSchema.safeParse({ mode: "custom" }).success).toBe(false);
    expect(AgentSkillSelectionSchema.safeParse({ mode: "unknown" }).success).toBe(false);
  });
});
