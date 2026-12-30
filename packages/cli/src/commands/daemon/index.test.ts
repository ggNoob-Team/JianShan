import type { Command } from "commander";
import { describe, expect, it } from "vitest";
import { createDaemonCommand } from "./index.js";

function findCommand(command: Command, name: string): Command {
  const child = command.commands.find((candidate) => candidate.name() === name);
  if (!child) throw new Error(`Command not found: ${name}`);
  return child;
}

function hasHomeOption(command: Command): boolean {
  return command.options.map((option) => option.long).includes("--home");
}

describe("createDaemonCommand", () => {
  it("registers the daemon lifecycle and configuration commands", async () => {
    const command = await createDaemonCommand();

    expect(command.name()).toBe("daemon");
    expect(command.commands.map((child) => child.name())).toEqual([
      "start",
      "run",
      "status",
      "stop",
      "restart",
      "reload",
      "pair",
      "config",
      "autostart",
      "set-password",
    ]);
  });

  it("requires local-home options for local-only commands", async () => {
    const command = await createDaemonCommand();

    for (const name of ["start", "run", "set-password"]) {
      expect(hasHomeOption(findCommand(command, name))).toBe(true);
    }

    for (const name of ["config", "autostart"]) {
      const child = findCommand(command, name);
      expect(child.commands.length).toBeGreaterThan(0);
      expect(child.commands.every(hasHomeOption)).toBe(true);
    }
  });
});
