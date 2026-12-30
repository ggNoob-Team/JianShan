import { describe, expect, expectTypeOf, it } from "vitest";
import type { PluginFooterSidebarGroup, PluginSidebarGroup } from "@/plugins/sidebar-groups";
import {
  arrangeSidebarItems,
  moveSidebarItem,
  setSidebarItemVisible,
  shownSidebarItems,
  sidebarPlaces,
  type SidebarItemSources,
  type SidebarLayout,
  type SidebarPlace,
} from "./arrangement";
import {
  pluginSidebarNavKey,
  type PluginSidebarNavItem,
  type SidebarNavItem,
  type SidebarNavPreference,
} from "./model";
import { testFooterSidebarGroup, testHeaderSidebarGroup } from "./testing";

const inbox = testHeaderSidebarGroup("inbox", "inbox");
const deploys = testHeaderSidebarGroup("deploys", "deploys");
const linear = testFooterSidebarGroup("linear", "linear");
const inboxIcon = testFooterSidebarGroup("inbox", "inbox-icon", "icon");
const toolsIcon = testFooterSidebarGroup("tools", "tools-icon", "icon");
const inboxKey = pluginSidebarNavKey(inbox);
const deploysKey = pluginSidebarNavKey(deploys);
const linearKey = pluginSidebarNavKey(linear);
const inboxIconKey = pluginSidebarNavKey(inboxIcon);
const toolsIconKey = pluginSidebarNavKey(toolsIcon);

function sources(input: {
  header?: SidebarNavPreference[];
  footer?: SidebarNavPreference[];
  headerPlugins?: PluginSidebarGroup[];
  footerPlugins?: PluginFooterSidebarGroup[];
}): SidebarItemSources {
  return {
    preferences: { header: input.header ?? [], footer: input.footer ?? [] },
    pluginGroups: { header: input.headerPlugins ?? [], footer: input.footerPlugins ?? [] },
  };
}

/** What Settings › Sidebar lists: each place with its rows and their arrows. */
function listed(layout: SidebarLayout, from: SidebarItemSources) {
  return sidebarPlaces(arrangeSidebarItems(layout, from)).map((place) => ({
    place: place.id,
    rows: place.entries.map((entry) => ({
      key: entry.item.key,
      move: entry.move && [entry.move.up, entry.move.down],
    })),
  }));
}

function shownKeys(place: SidebarPlace): string[] {
  return shownSidebarItems(place).map((item) => item.key);
}

/** Applies a command's change to the sources, the way the settings store does. */
function apply(
  from: SidebarItemSources,
  change: Partial<SidebarItemSources["preferences"]>,
): SidebarItemSources {
  return { ...from, preferences: { ...from.preferences, ...change } };
}

const summary = { place: "summary", rows: [{ key: "usage", move: null }] };

const shortcuts = {
  place: "shortcuts",
  rows: [
    { key: "new-workspace", move: [false, true] },
    { key: "history", move: [true, true] },
    { key: "search", move: [true, true] },
    { key: "schedules", move: [true, true] },
    { key: "recent", move: [true, true] },
    { key: "notes", move: [true, true] },
    { key: "quick-input", move: [true, false] },
  ],
};

describe("arrangeSidebarItems on compact", () => {
  it("lists the built-in shortcuts on a stock phone", () => {
    const stock = sources({});
    const arrangement = arrangeSidebarItems("compact", stock);

    expect(listed("compact", stock)).toEqual([summary, shortcuts]);
    expect(shownKeys(arrangement.plugins)).toEqual([]);
    expect(shownKeys(arrangement.more)).toEqual([]);
  });

  it("lists header plugins under Plugins and footer plugins under More, ordered among themselves", () => {
    const from = sources({
      headerPlugins: [inbox, deploys],
      footerPlugins: [linear],
      header: [
        { key: inboxKey, visible: true },
        { key: "new-workspace", visible: true },
        { key: deploysKey, visible: false },
      ],
    });
    const arrangement = arrangeSidebarItems("compact", from);

    expect(listed("compact", from)).toEqual([
      summary,
      shortcuts,
      {
        place: "plugins",
        rows: [
          { key: inboxKey, move: [false, true] },
          { key: deploysKey, move: [true, false] },
        ],
      },
      { place: "more", rows: [{ key: linearKey, move: null }] },
    ]);
    expect(shownKeys(arrangement.plugins)).toEqual([inboxKey]);
    expect(shownKeys(arrangement.more)).toEqual([linearKey]);
  });

  it("gives no arrows to a place with nothing to reorder", () => {
    const from = sources({ headerPlugins: [inbox], footerPlugins: [linear] });

    expect(listed("compact", from)).toEqual([
      summary,
      shortcuts,
      { place: "plugins", rows: [{ key: inboxKey, move: null }] },
      { place: "more", rows: [{ key: linearKey, move: null }] },
    ]);
    expect(listed("wide", sources({}))).toEqual([
      shortcuts,
      { place: "footer", rows: [{ key: "usage", move: null }] },
    ]);
  });

  it("types each place by what it holds", () => {
    const arrangement = arrangeSidebarItems("compact", sources({}));

    expectTypeOf(shownSidebarItems(arrangement.plugins)).toEqualTypeOf<
      PluginSidebarNavItem<"header">[]
    >();
    expectTypeOf(shownSidebarItems(arrangement.more)).toEqualTypeOf<
      PluginSidebarNavItem<"footer">[]
    >();
  });
});

describe("moveSidebarItem", () => {
  it("preserves saved shortcuts and shares reordering and visibility across layouts", () => {
    const from = sources({
      header: [
        { key: "search", visible: true },
        { key: "history", visible: false },
        { key: "new-workspace", visible: false },
        { key: "schedules", visible: true },
      ],
    });
    expect(shownKeys(arrangeSidebarItems("wide", from).shortcuts)).toEqual([
      "search",
      "schedules",
      "recent",
      "notes",
      "quick-input",
    ]);
    const moved = apply(
      from,
      moveSidebarItem({
        layout: "wide",
        sources: from,
        placeId: "shortcuts",
        key: "history",
        direction: "up",
      }),
    );
    const enabled = apply(
      moved,
      setSidebarItemVisible({
        layout: "compact",
        sources: moved,
        placeId: "shortcuts",
        key: "history",
        visible: true,
      }),
    );
    for (const layout of ["compact", "wide"] as const) {
      expect(shownKeys(arrangeSidebarItems(layout, enabled).shortcuts)).toEqual([
        "history",
        "search",
        "schedules",
        "recent",
        "notes",
        "quick-input",
      ]);
    }
  });

  it("swaps two plugin pills even when a built-in item sits between them in storage", () => {
    const from = sources({
      headerPlugins: [inbox, deploys],
      header: [
        { key: inboxKey, visible: true },
        { key: "search", visible: true },
        { key: deploysKey, visible: true },
      ],
    });

    const change = moveSidebarItem({
      layout: "compact",
      sources: from,
      placeId: "plugins",
      key: deploysKey,
      direction: "up",
    });
    const moved = arrangeSidebarItems("compact", apply(from, change));

    expect(shownKeys(moved.plugins)).toEqual([deploysKey, inboxKey]);
    expect(change.header?.slice(0, 3).map((preference) => preference.key)).toEqual([
      deploysKey,
      "search",
      inboxKey,
    ]);
  });

  it("leaves a place's fixed item where it is", () => {
    const from = sources({});

    expect(
      moveSidebarItem({
        layout: "wide",
        sources: from,
        placeId: "footer",
        key: "usage",
        direction: "down",
      }),
    ).toEqual({});
  });

  it("leaves an item alone when its place has nothing to reorder", () => {
    expect(
      moveSidebarItem({
        layout: "compact",
        sources: sources({ footerPlugins: [linear] }),
        placeId: "more",
        key: linearKey,
        direction: "up",
      }),
    ).toEqual({});
  });

  it("moves through header plugin items on wide", () => {
    const from = sources({ headerPlugins: [inbox, deploys] });

    const change = moveSidebarItem({
      layout: "wide",
      sources: from,
      placeId: "header",
      key: deploysKey,
      direction: "up",
    });

    expect(shownKeys(arrangeSidebarItems("wide", apply(from, change)).header)).toEqual([
      deploysKey,
      inboxKey,
    ]);
  });
});

describe("setSidebarItemVisible", () => {
  it("writes the stored list the place reads", () => {
    const from = sources({ footerPlugins: [linear] });

    const change = setSidebarItemVisible({
      layout: "wide",
      sources: from,
      placeId: "footer",
      key: "usage",
      visible: false,
    });

    expect(change.header).toBeUndefined();
    const hidden = apply(from, change);
    expect(shownKeys(arrangeSidebarItems("wide", hidden).footer)).toEqual([linearKey]);
    expect(shownKeys(arrangeSidebarItems("compact", hidden).summary)).toEqual([]);
    const restored = setSidebarItemVisible({
      layout: "compact",
      sources: hidden,
      placeId: "summary",
      key: "usage",
      visible: true,
    });
    expect(shownKeys(arrangeSidebarItems("wide", apply(hidden, restored)).footer)).toEqual([
      "usage",
      linearKey,
    ]);
  });
});

describe("arrangeSidebarItems on wide", () => {
  it("lists only header plugins under header and footer items under footer", () => {
    expect(
      listed("wide", sources({ headerPlugins: [inbox, deploys], footerPlugins: [linear] })),
    ).toEqual([
      shortcuts,
      {
        place: "header",
        rows: [
          { key: inboxKey, move: [false, true] },
          { key: deploysKey, move: [true, false] },
        ],
      },
      {
        place: "footer",
        rows: [
          { key: "usage", move: [false, true] },
          { key: linearKey, move: [true, false] },
        ],
      },
    ]);
  });

  it("hides what the user switches off", () => {
    const arrangement = arrangeSidebarItems(
      "wide",
      sources({
        headerPlugins: [inbox, deploys],
        header: [{ key: deploysKey, visible: false }],
      }),
    );

    expect(shownKeys(arrangement.header)).toEqual([inboxKey]);
  });

  it("types each place by its section", () => {
    const arrangement = arrangeSidebarItems("wide", sources({}));

    expectTypeOf(shownSidebarItems(arrangement.header)).toEqualTypeOf<
      PluginSidebarNavItem<"header">[]
    >();
    expectTypeOf(shownSidebarItems(arrangement.footer)).toEqualTypeOf<SidebarNavItem<"footer">[]>();
  });

  it("splits footerRows and footerIcons into separate ordered holdings on wide and merges on compact", () => {
    const from = sources({ footerPlugins: [linear, inboxIcon, toolsIcon] });

    expect(listed("wide", from)).toEqual([
      shortcuts,
      {
        place: "footer",
        rows: [
          { key: "usage", move: [false, true] },
          { key: linearKey, move: [true, false] },
          { key: inboxIconKey, move: [false, true] },
          { key: toolsIconKey, move: [true, false] },
        ],
      },
    ]);

    // Reordering a footer icon only moves within footerIcons, never into footerRows.
    const movedIcon = moveSidebarItem({
      layout: "wide",
      sources: from,
      placeId: "footer",
      key: toolsIconKey,
      direction: "up",
    });
    expect(shownKeys(arrangeSidebarItems("wide", apply(from, movedIcon)).footer)).toEqual([
      "usage",
      linearKey,
      toolsIconKey,
      inboxIconKey,
    ]);

    // Attempting to move the first footer icon up does not cross into footerRows.
    const topIconUp = moveSidebarItem({
      layout: "wide",
      sources: from,
      placeId: "footer",
      key: inboxIconKey,
      direction: "up",
    });
    expect(shownKeys(arrangeSidebarItems("wide", apply(from, topIconUp)).footer)).toEqual([
      "usage",
      linearKey,
      inboxIconKey,
      toolsIconKey,
    ]);

    // Toggling visibility hides only the targeted footer icon.
    const hiddenIcon = setSidebarItemVisible({
      layout: "wide",
      sources: from,
      placeId: "footer",
      key: inboxIconKey,
      visible: false,
    });
    expect(shownKeys(arrangeSidebarItems("wide", apply(from, hiddenIcon)).footer)).toEqual([
      "usage",
      linearKey,
      toolsIconKey,
    ]);

    // Compact More sheet lists both footer rows and footer icons in one ordered place.
    expect(listed("compact", from)).toEqual([
      summary,
      shortcuts,
      {
        place: "more",
        rows: [
          { key: linearKey, move: [false, true] },
          { key: inboxIconKey, move: [true, true] },
          { key: toolsIconKey, move: [true, false] },
        ],
      },
    ]);
  });
});
