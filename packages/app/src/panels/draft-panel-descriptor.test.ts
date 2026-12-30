import { describe, expect, it } from "vitest";
import { buildDraftPanelDescriptor } from "./draft-panel-descriptor";

function icon() {
  return null;
}

describe("draft panel descriptor", () => {
  it("uses the pending prompt as the creating label", () => {
    expect(
      buildDraftPanelDescriptor({ isCreating: true, pendingPrompt: "  Review PR  ", icon }),
    ).toMatchObject({
      label: "Review PR",
      subtitle: "Creating agent",
      tooltip: "Review PR",
      titleState: "ready",
      statusBucket: "running",
    });
  });

  it("falls back to New Agent while creating without a prompt", () => {
    expect(buildDraftPanelDescriptor({ isCreating: true, pendingPrompt: "  ", icon }).label).toBe(
      "New Agent",
    );
  });

  it("returns an idle new-agent descriptor when not creating", () => {
    expect(buildDraftPanelDescriptor({ isCreating: false, icon })).toMatchObject({
      label: "New Agent",
      subtitle: "New Agent",
      tooltip: "New Agent",
      statusBucket: null,
    });
  });
});
