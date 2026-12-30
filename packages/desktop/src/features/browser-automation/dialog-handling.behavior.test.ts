import vm from "node:vm";
import { describe, expect, it } from "vitest";

import {
  dialogAcceptValue,
  promptShimDrainScript,
  promptShimInstallScript,
  promptShimRestoreScript,
} from "./dialog-handling.js";

describe("browser automation dialog handling", () => {
  it("applies the safe accept and dismissal policy", () => {
    expect(dialogAcceptValue("alert")).toBe(true);
    expect(dialogAcceptValue("confirm")).toBe(false);
    expect(dialogAcceptValue("prompt")).toBe(false);
    expect(dialogAcceptValue("beforeunload")).toBe(false);
  });

  it("records prompt calls, drains them once, and restores the original prompt", () => {
    const context = vm.createContext({
      window: {
        prompt: (message: unknown, defaultValue: unknown) =>
          `original:${String(message)}:${String(defaultValue)}`,
      },
    });

    expect(vm.runInContext(promptShimInstallScript(), context)).toBe(true);
    expect(vm.runInContext('window.prompt("hello", "fallback")', context)).toBeNull();
    expect(vm.runInContext(promptShimDrainScript(), context)).toEqual([
      {
        type: "prompt",
        message: "hello",
        defaultValue: "fallback",
        action: "dismissed",
        timestamp: expect.any(Number),
      },
    ]);
    expect(vm.runInContext(promptShimDrainScript(), context)).toEqual([]);
    expect(vm.runInContext(promptShimRestoreScript(), context)).toBe(true);
    expect(vm.runInContext('window.prompt("hello", "fallback")', context)).toBe(
      "original:hello:fallback",
    );
  });
});
