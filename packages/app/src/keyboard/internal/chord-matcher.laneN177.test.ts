import { afterEach, describe, expect, it, vi } from "vitest";
import { parseChordString } from "../shortcut-string";
import { createChordMatcher } from "./chord-matcher";
import type { EffectiveKeybinding } from "./keybinding-registry";

function binding(id: string, combo: string): EffectiveKeybinding {
  return {
    id,
    actionId: id,
    owner: null,
    combo,
    defaultCombo: combo,
    parsedChord: parseChordString(combo),
    preventDefault: true,
    stopPropagation: false,
    holdRelease: false,
    isOverridden: false,
    registeredAt: 0,
  };
}

function key(
  keyValue: string,
  code: string,
  modifiers: Partial<Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "shiftKey" | "altKey">> = {},
) {
  return {
    key: keyValue,
    code,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    repeat: false,
    ...modifiers,
  };
}

describe("keyboard chord matcher user behavior", () => {
  afterEach(() => vi.useRealTimers());

  it("waits for a chord continuation, matches it, and resets after a non-match", () => {
    const matcher = createChordMatcher({ timeoutMs: 100 });
    const chord = binding("palette", "Mod+K Mod+P");
    expect(matcher.keyDown(key("k", "KeyK", { ctrlKey: true }), [chord], false)).toEqual({
      kind: "pending",
    });
    expect(matcher.keyDown(key("p", "KeyP", { ctrlKey: true }), [chord], false)).toEqual({
      kind: "matched",
      binding: chord,
    });
    expect(matcher.keyDown(key("x", "KeyX"), [chord], false)).toEqual({ kind: "none" });
  });

  it("keeps pending state through modifier keydown and drops it after timeout", () => {
    vi.useFakeTimers();
    const matcher = createChordMatcher({ timeoutMs: 100 });
    const chord = binding("palette", "Mod+K Mod+P");
    expect(matcher.keyDown(key("k", "KeyK", { ctrlKey: true }), [chord], false)).toEqual({
      kind: "pending",
    });
    expect(
      matcher.keyDown(key("Control", "ControlLeft", { ctrlKey: true }), [chord], false),
    ).toEqual({ kind: "pending" });
    vi.advanceTimersByTime(100);
    expect(matcher.keyDown(key("p", "KeyP", { ctrlKey: true }), [chord], false)).toEqual({
      kind: "none",
    });
  });
});
