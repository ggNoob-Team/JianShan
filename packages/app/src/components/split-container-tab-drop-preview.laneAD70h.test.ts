import { describe, expect, it } from "vitest";
import { computeTabDropPreview } from "./split-container-tab-drop-preview";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";

const tabs: WorkspaceTabDescriptor[] = [
  {
    key: "agent-a",
    tabId: "agent-a",
    kind: "agent",
    target: { kind: "agent", agentId: "agent-a" },
  },
  {
    key: "agent-b",
    tabId: "agent-b",
    kind: "agent",
    target: { kind: "agent", agentId: "agent-b" },
  },
  {
    key: "agent-c",
    tabId: "agent-c",
    kind: "agent",
    target: { kind: "agent", agentId: "agent-c" },
  },
];

describe("split-container tab drop preview lane AD70h", () => {
  it("computes insertion after a target when the dragged center is to its right", () => {
    expect(
      computeTabDropPreview({
        activePaneId: "main",
        activeTabId: "agent-a",
        overPaneId: "side",
        overTabId: "agent-b",
        targetTabs: tabs.slice(1),
        activeRect: { left: 180, width: 40 },
        overRect: { left: 80, width: 40 },
      }),
    ).toEqual({ paneId: "side", insertionIndex: 1, indicatorIndex: 1 });
  });

  it("adjusts same-pane insertion around the source and rejects unknown or zero-width targets", () => {
    expect(
      computeTabDropPreview({
        activePaneId: "main",
        activeTabId: "agent-a",
        overPaneId: "main",
        overTabId: "agent-c",
        targetTabs: tabs,
        activeRect: { left: 180, width: 40 },
        overRect: { left: 80, width: 40 },
      }),
    ).toEqual({ paneId: "main", insertionIndex: 2, indicatorIndex: 3 });
    expect(
      computeTabDropPreview({
        activePaneId: "main",
        activeTabId: "agent-a",
        overPaneId: "main",
        overTabId: "unknown",
        targetTabs: tabs,
        activeRect: { left: 0, width: 20 },
        overRect: { left: 0, width: 40 },
      }),
    ).toBeNull();
    expect(
      computeTabDropPreview({
        activePaneId: "main",
        activeTabId: "agent-a",
        overPaneId: "main",
        overTabId: "agent-b",
        targetTabs: tabs,
        activeRect: { left: 0, width: 20 },
        overRect: { left: 0, width: 0 },
      }),
    ).toBeNull();
  });
});
