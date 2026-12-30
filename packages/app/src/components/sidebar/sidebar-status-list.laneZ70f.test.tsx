import { describe, expect, it } from "vitest";
import { collectVisibleKeys } from "./workspaces/internal/projection";
import type { SidebarSection } from "./workspaces/internal/types";

const sections: SidebarSection[] = [
  {
    key: "workspaces",
    orderKey: null,
    expandKey: null,
    header: null,
    body: [
      {
        kind: "sections",
        items: [
          {
            key: "host-a",
            orderKey: null,
            expandKey: null,
            header: null,
            body: [],
            layout: "group",
            rows: {
              kind: "all",
              items: [{ key: "host-a:one", project: null, hostBadge: null, canPin: false }],
              order: null,
              listTestID: "host-a-rows",
            },
          },
        ],
        order: null,
      },
    ],
    rows: {
      kind: "all",
      items: [{ key: "host-a:leading", project: null, hostBadge: null, canPin: false }],
      order: null,
      listTestID: "workspace-rows",
    },
    layout: "section",
  },
];

describe("sidebar status projection migration", () => {
  it("collects leading and nested workspace keys in visible order", () => {
    expect(collectVisibleKeys(sections, null)).toEqual(["host-a:leading", "host-a:one"]);
  });

  it("reveals the active row even when a group would otherwise hide it", () => {
    expect(collectVisibleKeys(sections, "host-a:one")).toEqual(["host-a:leading", "host-a:one"]);
  });
});
