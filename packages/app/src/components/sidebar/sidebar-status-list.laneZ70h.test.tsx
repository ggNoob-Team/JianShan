import { describe, expect, it } from "vitest";
import { collectVisibleKeys } from "./workspaces/internal/projection";
import type { SidebarSection } from "./workspaces/internal/types";

const foldedSections: SidebarSection[] = [
  {
    key: "folded",
    orderKey: null,
    expandKey: null,
    header: null,
    body: [],
    layout: "section",
    rows: {
      kind: "collapsed",
      hiddenItems: [{ key: "hidden-row", project: null, hostBadge: null, canPin: false }],
    },
  },
];

describe("sidebar status recovery projection", () => {
  it("keeps collapsed rows out of visible selection keys", () => {
    expect(collectVisibleKeys(foldedSections, null)).toEqual([]);
  });

  it("reveals the active collapsed row for workspace navigation", () => {
    expect(collectVisibleKeys(foldedSections, "hidden-row")).toEqual(["hidden-row"]);
  });
});
