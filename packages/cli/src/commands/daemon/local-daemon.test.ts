import { Command } from "commander";
import { describe, expect, it } from "vitest";
import { parseTimeoutMs, rejectRemovedLaunchFlags } from "./local-daemon.js";

describe("daemon local command helpers", () => {
  it("uses the default timeout and rounds positive fractional seconds up", () => {
    expect(parseTimeoutMs(undefined)).toBe(600_000);
    expect(parseTimeoutMs("1.001")).toBe(1001);
    expect(parseTimeoutMs(2)).toBe(2000);
  });

  it("rejects missing, non-positive, and non-finite timeout values", () => {
    for (const value of ["0", "-1", "Infinity", "not-a-number"]) {
      expect(() => parseTimeoutMs(value)).toThrowError();
    }
  });

  it("reports removed launch flags before the command action runs", async () => {
    const command = rejectRemovedLaunchFlags(new Command("start"))
      .action(() => undefined)
      .exitOverride();

    await expect(command.parseAsync(["--port", "1234"], { from: "user" })).rejects.toMatchObject({
      code: "REMOVED_LAUNCH_OPTION",
      message: expect.stringContaining("--port was removed"),
    });
  });

  it("accepts a command without removed flags", async () => {
    const command = rejectRemovedLaunchFlags(new Command("start"))
      .action(() => undefined)
      .exitOverride();
    await expect(command.parseAsync([], { from: "user" })).resolves.toBe(command);
  });
});
