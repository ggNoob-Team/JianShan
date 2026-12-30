import { describe, expect, it } from "vitest";
import {
  createNativeTerminalKeyEvent,
  resolveHardwareTerminalKey,
  resolveNativeTerminalKey,
} from "./terminal-key-events";

describe("native terminal key resolution", () => {
  it("accepts directional DOM keys and rejects unrelated keys", () => {
    expect(resolveNativeTerminalKey("ArrowUp")).toBe("ArrowUp");
    expect(resolveNativeTerminalKey("ArrowRight")).toBe("ArrowRight");
    expect(resolveNativeTerminalKey("Enter")).toBeNull();
    expect(resolveHardwareTerminalKey({ code: "ArrowLeft", key: "Unidentified" })).toBe(
      "ArrowLeft",
    );
    expect(resolveHardwareTerminalKey({ code: "KeyA", key: "Enter" })).toBeNull();
  });

  it("creates a complete modifier event for a native input boundary", () => {
    expect(createNativeTerminalKeyEvent("ArrowDown", { ctrl: true, alt: true })).toEqual({
      key: "ArrowDown",
      ctrl: true,
      shift: false,
      alt: true,
      meta: false,
    });
  });
});
