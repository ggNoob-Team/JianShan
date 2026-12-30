import { describe, expect, it } from "vitest";
import {
  resolveEffectiveSidebarSelection,
  resolveNoProjectCreateServerId,
} from "./workspaces/internal/projection";

describe("sidebar model migration boundaries", () => {
  it("does not select a workspace from project mode while selection is disabled", () => {
    expect(
      resolveEffectiveSidebarSelection({
        selected: { serverId: "host", workspaceId: "workspace" },
        selectionEnabled: false,
        groupMode: "project",
      }),
    ).toBeNull();
    expect(
      resolveEffectiveSidebarSelection({
        selected: { serverId: "host", workspaceId: "workspace" },
        selectionEnabled: false,
        groupMode: "status",
      }),
    ).toEqual({ serverId: "host", workspaceId: "workspace" });
  });

  it("keeps an active capable host for no-project creation", () => {
    const target = {
      kind: "noProject" as const,
      fallbackServerId: "fallback",
      connectedCapableServerIds: ["host-a", "host-b"],
      testID: "new-project",
    };
    expect(resolveNoProjectCreateServerId(target, "host-b")).toBe("host-b");
    expect(resolveNoProjectCreateServerId(target, "offline")).toBe("fallback");
  });
});
