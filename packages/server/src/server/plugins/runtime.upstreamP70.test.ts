import { describe, expect, test } from "vitest";
import pino from "pino";
import { PluginRuntime } from "./runtime.js";

describe("plugin runtime offline lifecycle", () => {
  test("reports an unexpected exit and releases a missing plugin without spawning a process", async () => {
    const exits: Array<{ id: string; reason: string }> = [];
    const runtime = new PluginRuntime(pino({ level: "silent" }), "0.22.4", {
      spawnChild: () => {
        throw new Error("spawn must not be reached");
      },
    });
    const unsubscribe = runtime.subscribeUnexpectedExit((id, reason) => exits.push({ id, reason }));
    try {
      await expect(runtime.stopPluginById("missing-plugin")).resolves.toBe(false);
      expect(exits).toEqual([]);
      expect(runtime.catalog()).toEqual([]);
    } finally {
      unsubscribe();
      await runtime.stopAll();
    }
  });
});
