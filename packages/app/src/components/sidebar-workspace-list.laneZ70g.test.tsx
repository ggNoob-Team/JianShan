import { afterEach, describe, expect, it } from "vitest";
import { useSidebarOrderStore } from "@/stores/sidebar-order-store";
import { persistRowReorder, persistSectionReorder } from "./sidebar/workspaces/internal/actions";

afterEach(() => {
  useSidebarOrderStore.setState({
    projectOrder: [],
    pinnedWorkspaceOrder: [],
    hostOrder: [],
    workspaceOrderByProject: {},
  });
});

describe("sidebar workspace list migration reorder actions", () => {
  it("persists a changed project workspace order while preserving hidden rows", () => {
    useSidebarOrderStore.setState({
      workspaceOrderByProject: { project: ["hidden", "one", "two"] },
    });

    expect(persistRowReorder({ kind: "workspaces", viewKey: "project" }, ["two", "one"])).toBe(
      true,
    );
    expect(useSidebarOrderStore.getState().workspaceOrderByProject.project).toEqual([
      "two",
      "one",
      "hidden",
    ]);
    expect(persistRowReorder({ kind: "workspaces", viewKey: "project" }, ["two", "one"])).toBe(
      false,
    );
  });

  it("persists host section order while retaining an unrendered host", () => {
    useSidebarOrderStore.setState({ hostOrder: ["host-a", "offline", "host-b"] });

    expect(persistSectionReorder({ kind: "hosts" }, ["host-b", "host-a"])).toBe(true);
    expect(useSidebarOrderStore.getState().hostOrder).toEqual(["host-b", "host-a", "offline"]);
  });
});
