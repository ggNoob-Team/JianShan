import { describe, expect, it } from "vitest";
import { createActionRegistry, createActionScopeStore } from "@/actions";
import { CORE_BINDINGS } from "@/core-actions/internal/bindings";
import { createKeybindingRegistry } from "@/keyboard/internal/keybinding-registry";
import { resolveKeyboardFocusScope } from "./focus-scope";
import { createShortcutOverrideStore, withOverride } from "./shortcut-override-store";
import {
  comboStringToShortcutKeys,
  parseChordString,
  parseShortcutString,
} from "./shortcut-string";

describe("keyboard action routing and persistence", () => {
  it("maps display aliases and parses chords without mutating input", () => {
    expect(comboStringToShortcutKeys("Cmd+Shift+ArrowDown")).toEqual(["mod", "shift", "Down"]);
    expect(parseChordString("Ctrl+K Cmd+P")).toEqual([
      parseShortcutString("Ctrl+K"),
      parseShortcutString("Cmd+P"),
    ]);
    expect(() => parseShortcutString("Ctrl+Shift")).toThrow("no key part");
  });

  it("classifies focus by command center ancestry", () => {
    expect(resolveKeyboardFocusScope({ target: null, commandCenterOpen: false })).toBe("other");
    expect(resolveKeyboardFocusScope({ target: null, commandCenterOpen: true })).toBe(
      "command-center",
    );
  });

  it("leaves a shortcut on the platform while editable and terminal focus own the key", () => {
    const scopes = createActionScopeStore();
    const actions = createActionRegistry({ scopes });
    actions.registerAction({ id: "paseo/test.focused", title: "Focused", run: () => {} });
    const registry = createKeybindingRegistry({ actions, scopes });
    registry.registerBinding({
      id: "focused",
      actionId: "paseo/test.focused",
      combo: "Ctrl+J",
      when: { editable: false, terminal: false },
    });
    const event = {
      key: "j",
      code: "KeyJ",
      ctrlKey: true,
      altKey: false,
      metaKey: false,
      shiftKey: false,
      repeat: false,
    };
    expect(
      registry.dispatchKeyDown(event, {
        isMac: false,
        usesDesktopBindings: true,
        focusScope: "editable",
        commandCenterOpen: false,
      }).handled,
    ).toBe(false);
    expect(
      registry.dispatchKeyDown(event, {
        isMac: false,
        usesDesktopBindings: true,
        focusScope: "terminal",
        commandCenterOpen: false,
      }).handled,
    ).toBe(false);
    expect(
      registry.dispatchKeyDown(event, {
        isMac: false,
        usesDesktopBindings: true,
        focusScope: "other",
        commandCenterOpen: false,
      }).handled,
    ).toBe(true);
    registry.dispose();
  });

  it("routes workspace index actions through the app-shell action registry with one-based indexes", () => {
    const scopes = createActionScopeStore();
    const actions = createActionRegistry({ scopes });
    const navigated: number[] = [];
    actions.registerAction({
      id: "paseo/workspace.navigate.index",
      title: "Jump to workspace",
      run: ({ index }) => {
        if (index !== undefined) navigated.push(index);
      },
    });

    expect(actions.dispatch("paseo/workspace.navigate.index", { index: 1 })).toBe(true);
    expect(actions.dispatch("paseo/workspace.navigate.index", { index: 0 })).toBe(true);
    expect(actions.dispatch("paseo/workspace.navigate.index")).toBe(true);
    expect(navigated).toEqual([1, 0]);
    expect(actions.canDispatch("paseo/workspace.navigate.index")).toBe(true);
  });

  it("resolves current core action bindings and restores an override after removal", () => {
    const scopes = createActionScopeStore();
    const actions = createActionRegistry({ scopes });
    const registry = createKeybindingRegistry({ actions, scopes });
    registry.registerBindings(CORE_BINDINGS);
    const platform = { isMac: true, usesDesktopBindings: true };

    expect(registry.getDisplayKeys("paseo/workspace.navigate.index", platform)).toEqual([
      ["mod", "1-9"],
    ]);
    expect(registry.getDisplayKeys("paseo/workspace.tab.navigate.index", platform)).toEqual([
      ["mod", "alt", "1-9"],
    ]);
    expect(withOverride({ binding: "Cmd+K" }, "binding", undefined)).toEqual({});
    expect(withOverride({ binding: "Cmd+K" }, "binding", null)).toEqual({ binding: null });
    registry.dispose();
  });

  it("restores cached shortcut overrides after a failed persistence write", async () => {
    let cached: Record<string, string | null> = {};
    let writes = 0;
    const errors: unknown[] = [];
    const store = createShortcutOverrideStore({
      cache: {
        read: () => ({ ...cached }),
        write: (next) => {
          cached = { ...next };
        },
      },
      storage: {
        write: async () => {
          writes += 1;
          if (writes === 1) throw new Error("storage offline");
        },
        remove: async () => undefined,
      },
      onError: (error) => errors.push(error),
    });

    await store.set("binding", "Ctrl+K");
    expect(cached).toEqual({});
    expect(errors).toHaveLength(1);
    await store.set("binding", "Ctrl+P");
    expect(cached).toEqual({ binding: "Ctrl+P" });
  });
});
