import { describe, expect, it } from "vitest";
import {
  BUILTIN_SIDEBAR_ITEM_IDS,
  builtinSidebarNavLabelKey,
  builtinSidebarNavShortcutAction,
  moveSidebarNavItem,
  pluginSidebarNavKey,
  resolveSidebarNavItems,
  setSidebarNavItemVisible,
} from "./model";
import type { PluginSidebarGroup } from "@/plugins/sidebar-groups";

function plugin(pluginId: string, contributionId: string): PluginSidebarGroup {
  return {
    kind: "item",
    key: `${pluginId}/${contributionId}`,
    pluginId,
    contributionId,
    title: `${pluginId} title`,
    targets: [],
  };
}

describe("sidebar navigation preference flows", () => {
  it("keeps built-in labels and shortcut ownership aligned", () => {
    expect(builtinSidebarNavLabelKey("new-workspace")).toBe("sidebar.actions.newWorkspace");
    expect(builtinSidebarNavShortcutAction("new-workspace")).toBe("paseo/workspace.new");
    expect(builtinSidebarNavShortcutAction("search")).toBe("paseo/command-center.toggle");
    expect(builtinSidebarNavShortcutAction("schedules")).toBeNull();
    expect(BUILTIN_SIDEBAR_ITEM_IDS.footer).toEqual(["usage"]);
  });

  it("resolves persisted order, visibility, duplicate entries, and newly available plugins", () => {
    const extra = plugin("plugin-a", "reports");
    const key = pluginSidebarNavKey(extra);
    const items = resolveSidebarNavItems({
      section: "header",
      pluginGroups: [extra],
      preferences: [
        { key: "search", visible: false },
        { key: "search", visible: true },
        { key, visible: false },
        { key: "disconnected-plugin", visible: false },
        { key: "unknown-builtin", visible: true },
      ],
    });

    expect(items.slice(0, 3)).toEqual([
      { kind: "builtin", key: "search", id: "search", visible: false },
      { kind: "plugin", key, group: extra, visible: false },
      { kind: "builtin", key: "new-workspace", id: "new-workspace", visible: true },
    ]);
    expect(items.find((item) => item.key === "usage")).toBeUndefined();
  });

  it("adds footer builtins with their opt-in default visibility", () => {
    expect(
      resolveSidebarNavItems({ section: "footer", pluginGroups: [], preferences: [] }),
    ).toEqual([{ kind: "builtin", key: "usage", id: "usage", visible: true }]);
  });

  it("moves only existing items and preserves unavailable persisted entries", () => {
    const items = resolveSidebarNavItems({ section: "header", pluginGroups: [], preferences: [] });
    const previous = [{ key: "offline-plugin", visible: true }];
    const moved = moveSidebarNavItem({
      items,
      among: items.map((item) => item.key),
      key: "search",
      direction: "up",
      previous,
    });
    expect(moved.slice(0, 4)).toEqual([
      { key: "offline-plugin", visible: true },
      { key: "search", visible: true },
      { key: "new-workspace", visible: true },
      { key: "schedules", visible: true },
    ]);
    expect(
      moveSidebarNavItem({
        items,
        among: items.map((item) => item.key),
        key: "new-workspace",
        direction: "up",
        previous,
      }),
    ).toEqual([
      { key: "offline-plugin", visible: true },
      ...items.map((item) => ({ key: item.key, visible: item.visible })),
    ]);
  });

  it("changes visibility without changing the resolved order", () => {
    const items = resolveSidebarNavItems({ section: "header", pluginGroups: [], preferences: [] });
    expect(
      setSidebarNavItemVisible({
        items,
        key: "quick-input",
        visible: false,
        previous: [],
      }).find((item) => item.key === "quick-input"),
    ).toEqual({ key: "quick-input", visible: false });
  });
});
