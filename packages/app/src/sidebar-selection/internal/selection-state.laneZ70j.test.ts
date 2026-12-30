import { describe, expect, it } from "vitest";
import {
  enterWorkspaceSelection,
  reconcileWorkspaceSelection,
  selectWorkspaceRange,
  toggleWorkspaceSelection,
} from "./selection-state";

describe("sidebar workspace selection P1 recovery", () => {
  it("builds and shrinks a Finder-style range without losing earlier picks", () => {
    let state = enterWorkspaceSelection("one");
    state = toggleWorkspaceSelection(state, "three");
    state = selectWorkspaceRange(state, "five", ["one", "two", "three", "four", "five"]);
    expect([...state.selectedKeys].sort()).toEqual(["five", "one", "three", "four"].sort());
    state = selectWorkspaceRange(state, "four", ["one", "two", "three", "four", "five"]);
    expect([...state.selectedKeys].sort()).toEqual(["one", "three", "four"].sort());
  });

  it("reconciles removed workspaces and clears a missing anchor", () => {
    let state = enterWorkspaceSelection("one");
    state = toggleWorkspaceSelection(state, "two");
    const next = reconcileWorkspaceSelection(state, new Set(["one"]));
    expect({
      active: next.active,
      selected: [...next.selectedKeys],
      anchor: next.anchorKey,
    }).toEqual({
      active: true,
      selected: ["one"],
      anchor: null,
    });
  });
});
