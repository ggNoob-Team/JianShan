import { describe, expect, it } from "vitest";
import { acceptsWorkspaceTabDrop } from "./workspace-tab-drag-policy";

describe("workspace tab drag policy", () => {
  it("allows every destination when cross-pane dragging is enabled", () => {
    expect(
      acceptsWorkspaceTabDrop(true, "main", { kind: "split-pane-drop", paneId: "other" }),
    ).toBe(true);
  });

  it("keeps tab drops pane-local when cross-pane dragging is disabled", () => {
    expect(acceptsWorkspaceTabDrop(false, "main", { kind: "workspace-tab", paneId: "main" })).toBe(
      true,
    );
    expect(acceptsWorkspaceTabDrop(false, "main", { kind: "workspace-tab", paneId: "other" })).toBe(
      false,
    );
  });

  it("rejects split-pane drops without the cross-pane permission", () => {
    expect(
      acceptsWorkspaceTabDrop(false, "main", { kind: "split-pane-drop", paneId: "main" }),
    ).toBe(false);
  });
});
