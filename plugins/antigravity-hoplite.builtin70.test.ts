import { describe, expect, it } from "vitest";
import { createAntigravityProvider } from "./antigravity-provider/server/provider.js";
import { createHopliteProvider } from "./hoplite-provider/server/provider.js";
import { runPhaseTransformer } from "./hoplite-provider/server/run-phase.js";

describe("Antigravity and Hoplite public provider behavior", () => {
  it("registers Antigravity as an ACP provider with on-demand catalog discovery", () => {
    expect(createAntigravityProvider()).toMatchObject({
      id: "antigravity",
      label: "Antigravity",
      command: ["agy", "acp"],
      catalogRefresh: "on_demand",
    });
  });

  it("keeps Hoplite as its configured local ACP bridge", () => {
    expect(createHopliteProvider()).toMatchObject({
      id: "hoplite",
      label: "Hoplite",
      command: ["hoplite", "acp"],
      requiresConfiguration: true,
    });
  });

  it("opens a Hoplite run phase as one timeline tool call and closes the same item", () => {
    const context = { sessionId: "session-1" };
    expect(
      runPhaseTransformer.notification?.(
        {
          method: "_hoplite/run_phase",
          params: { runId: "run-1", phase: "provisioning", label: null },
        },
        context,
      ),
    ).toEqual({
      type: "timeline",
      item: {
        type: "tool_call",
        id: "hoplite-run-phase:run-1",
        callId: "hoplite-run-phase:run-1",
        name: "Hoplite workspace",
        detail: { type: "plain_text", label: "provisioning", icon: "wrench" },
        status: "running",
        error: null,
      },
    });
    expect(
      runPhaseTransformer.notification?.(
        {
          method: "_hoplite/run_phase",
          params: { runId: "run-1", phase: null, label: null },
        },
        context,
      ),
    ).toMatchObject({ item: { id: "hoplite-run-phase:run-1", status: "completed" } });
  });

  it("ignores malformed and unrelated Hoplite notifications", () => {
    const context = { sessionId: "session-1" };
    expect(
      runPhaseTransformer.notification?.(
        {
          method: "_hoplite/run_phase",
          params: { runId: "", phase: "x", label: "bad" },
        },
        context,
      ),
    ).toBeNull();
    expect(runPhaseTransformer.notification?.({ method: "other", params: {} }, context)).toBeNull();
  });
});

it("reports an unavailable Antigravity installation through its public status API", async () => {
  const provider = createAntigravityProvider();
  await expect(provider.status!({})).resolves.toMatchObject({
    available: false,
    diagnostic: expect.stringContaining("Install Antigravity 1.5.1"),
  });
});
