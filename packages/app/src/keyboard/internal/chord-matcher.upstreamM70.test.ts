import { describe, expect, it } from "vitest";
import { createActionRegistry, createActionScopeStore } from "@/actions";
import { createChordMatcher } from "./chord-matcher";
import { createKeybindingRegistry } from "./keybinding-registry";
import type { KeyboardShortcutInput } from "./key-event";

function key(
  input: Partial<KeyboardShortcutInput> & { key: string; code: string },
): KeyboardShortcutInput {
  return {
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    repeat: false,
    ...input,
  };
}

describe("upstream chord matcher boundaries", () => {
  it("resets a pending chord when an unrelated binding table is supplied", () => {
    const scopes = createActionScopeStore();
    const actions = createActionRegistry({ scopes });
    const registry = createKeybindingRegistry({ actions, scopes });
    registry.registerBindings([
      { id: "split", actionId: "workspace/split", combo: "Ctrl+W S" },
      { id: "close", actionId: "workspace/close", combo: "Ctrl+Q" },
    ]);
    const matcher = createChordMatcher();
    const split = registry.getBindings().filter((binding) => binding.id === "split");
    const close = registry.getBindings().filter((binding) => binding.id === "close");

    expect(matcher.keyDown(key({ key: "w", code: "KeyW", ctrlKey: true }), split, false)).toEqual({
      kind: "pending",
    });
    expect(matcher.keyDown(key({ key: "q", code: "KeyQ", ctrlKey: true }), close, false)).toEqual({
      kind: "none",
    });
    expect(matcher.keyDown(key({ key: "s", code: "KeyS" }), split, false)).toEqual({
      kind: "none",
    });
    registry.dispose();
  });
});
