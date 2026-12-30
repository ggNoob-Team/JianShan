import { describe, expect, it } from "vitest";
import { runDesktopStartup } from "./desktop-startup.js";

describe("desktop startup lane I-i behavior", () => {
  it("returns before GUI initialization when CLI passthrough handles the launch", async () => {
    const events: string[] = [];

    await runDesktopStartup({
      hasPendingGuiLaunchRequest: false,
      runCliPassthroughIfRequested: async () => {
        events.push("cli");
        return true;
      },
      inheritLoginShellEnv: () => events.push("env"),
      bootstrapGui: async () => {
        events.push("gui");
      },
    });

    expect(events).toEqual(["cli"]);
  });

  it("preserves GUI startup ordering when passthrough declines", async () => {
    const events: string[] = [];

    await runDesktopStartup({
      hasPendingGuiLaunchRequest: false,
      runCliPassthroughIfRequested: async () => {
        events.push("cli");
        return false;
      },
      inheritLoginShellEnv: () => events.push("env"),
      bootstrapGui: async () => {
        events.push("gui");
      },
    });

    expect(events).toEqual(["cli", "env", "gui"]);
  });

  it("skips passthrough for a pending GUI launch and still awaits GUI bootstrap", async () => {
    const events: string[] = [];

    await runDesktopStartup({
      hasPendingGuiLaunchRequest: true,
      runCliPassthroughIfRequested: async () => {
        events.push("cli");
        return true;
      },
      inheritLoginShellEnv: () => events.push("env"),
      bootstrapGui: async () => {
        events.push("gui");
      },
    });

    expect(events).toEqual(["env", "gui"]);
  });
});
