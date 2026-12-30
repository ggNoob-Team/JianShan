import { describe, expect, it } from "vitest";
import { buildGroupingContribution } from "./root-contributions";
import { createCommandCenterRegistry } from "./registry";
import { createActionRegistry, createActionScopeStore } from "@/actions";
import { CORE_BINDINGS } from "@/core-actions/internal/bindings";
import { createKeybindingRegistry } from "@/keyboard/internal/keybinding-registry";
import type { CommandCenterContribution } from "./contributions";

function action(id: string, rank = 0): CommandCenterContribution {
  return {
    id,
    group: "actions",
    groupRank: 0,
    rank,
    keywords: [],
    visibility: "always",
    run: () => undefined,
    presentation: { kind: "action", title: id, sectionTitle: "Actions" },
  };
}

describe("command center registry", () => {
  it("sorts registered contributions and notifies only on changed snapshots", () => {
    const registry = createCommandCenterRegistry();
    const changes: number[] = [];
    registry.subscribe(() => changes.push(registry.getSnapshot().contributions.length));
    const owner = { sourceId: "source", token: Symbol("owner") };

    const contributions = [action("second", 2), action("first", 1)];
    registry.replace({ owner, contributions });
    expect(registry.getSnapshot().contributions.map((item) => item.id)).toEqual([
      "source:first",
      "source:second",
    ]);
    registry.replace({ owner, contributions });
    expect(changes).toEqual([2]);
  });

  it("rejects duplicate contribution ids within a registration and namespaces distinct sources", () => {
    const registry = createCommandCenterRegistry();
    const first = { sourceId: "first", token: Symbol("first") };
    expect(() =>
      registry.replace({ owner: first, contributions: [action("same"), action("same")] }),
    ).toThrow("Duplicate Command Center contribution id: first:same");
    registry.replace({ owner: first, contributions: [action("same")] });
    const second = { sourceId: "second", token: Symbol("second") };
    registry.replace({ owner: second, contributions: [action("same")] });
    expect(registry.getSnapshot().contributions.map((item) => item.id)).toEqual([
      "first:same",
      "second:same",
    ]);
  });

  it("removes only the current owner token and publishes the empty singleton", () => {
    const registry = createCommandCenterRegistry();
    const owner = { sourceId: "source", token: Symbol("current") };
    registry.replace({ owner, contributions: [action("item")] });
    registry.remove({ sourceId: "source", token: Symbol("stale") });
    expect(registry.getSnapshot().contributions).toHaveLength(1);
    registry.remove(owner);
    expect(registry.getSnapshot()).toEqual({ contributions: [] });
  });
});

describe("command center root contribution", () => {
  it("names and runs the next grouping mode", () => {
    let selected: string | null = null;
    const contribution = buildGroupingContribution({
      groupMode: "project",
      labels: {
        section: "Group chats",
        groupByProject: "By project",
        groupByStatus: "By status",
        groupByHost: "By host",
        noGrouping: "No grouping",
      },
      icons: {},
      setGroupMode: (mode) => {
        selected = mode;
      },
    });

    expect(contribution.presentation).toMatchObject({
      title: "By status",
      sectionTitle: "Group chats",
    });
    contribution.run?.();
    expect(selected).toBe("status");
  });
});

describe("workspace command center shortcuts", () => {
  it("resolves the current Mac defaults from the action-keybinding registry", () => {
    const scopes = createActionScopeStore();
    const actions = createActionRegistry({ scopes });
    const registry = createKeybindingRegistry({ actions, scopes });
    for (const actionId of [
      "paseo/workspace.tab.target.agent",
      "paseo/workspace.terminal.new",
      "paseo/workspace.pane.close",
    ]) {
      actions.registerAction({ id: actionId, title: actionId });
    }
    registry.registerBindings(CORE_BINDINGS);

    expect(
      registry.getDisplayKeys("paseo/workspace.tab.target.agent", {
        isMac: true,
        usesDesktopBindings: true,
      }),
    ).toEqual([["mod", "shift", "A"]]);
    expect(
      registry.getDisplayKeys("paseo/workspace.terminal.new", {
        isMac: true,
        usesDesktopBindings: true,
      }),
    ).toEqual([["ctrl", "shift", "`"]]);
    expect(
      registry.getDisplayKeys("paseo/workspace.pane.close", {
        isMac: true,
        usesDesktopBindings: true,
      }),
    ).toEqual([["mod", "shift", "W"]]);
    expect(
      registry.getDisplayKeys("paseo/unknown.action", { isMac: true, usesDesktopBindings: true }),
    ).toBeNull();
    registry.dispose();
  });
});
