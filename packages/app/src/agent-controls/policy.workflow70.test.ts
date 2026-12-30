import { describe, expect, it } from "vitest";
import type { AgentMode } from "@getpaseo/protocol/agent-types";
import { isPlanningAgentMode, resolveNonPlanningModeId } from "./policy";

describe("agent control policy workflow", () => {
  it("falls back to the first executable mode when the stored default is unavailable", () => {
    const modes = [
      { id: "plan", label: "Plan", colorTier: "planning" },
      { id: "safe", label: "Safe", colorTier: "safe" },
      { id: "full", label: "Full", colorTier: "dangerous" },
    ] satisfies AgentMode[];

    expect(resolveNonPlanningModeId(modes, null)).toBe("safe");
    expect(resolveNonPlanningModeId(modes, "removed-mode")).toBe("safe");
  });

  it("does not classify a similarly named mode as planning without the planning marker", () => {
    expect(isPlanningAgentMode({ id: "planner", colorTier: "safe" })).toBe(false);
    expect(isPlanningAgentMode({ id: "provider#plan", colorTier: "safe" })).toBe(true);
  });
});
