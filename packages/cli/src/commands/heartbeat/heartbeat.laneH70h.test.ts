import { describe, expect, it } from "vitest";
import { createHeartbeatCommand } from "./index.js";

describe("heartbeat CLI command surface", () => {
  it("exposes create, update, and delete with their required agent-scoped inputs", () => {
    const command = createHeartbeatCommand();

    expect(command.name()).toBe("heartbeat");
    expect(command.commands.map((child) => child.name())).toEqual(["create", "update", "delete"]);

    const create = command.commands.find((child) => child.name() === "create");
    expect(create?.registeredArguments.map((argument) => argument.name())).toEqual(["prompt"]);
    expect(create?.options.map((option) => option.long)).toEqual(
      expect.arrayContaining(["--cron", "--timezone", "--name", "--max-runs", "--expires-in"]),
    );

    const update = command.commands.find((child) => child.name() === "update");
    expect(update?.registeredArguments.map((argument) => argument.name())).toEqual(["id"]);
    expect(update?.options.map((option) => option.long)).toEqual(
      expect.arrayContaining(["--cron", "--timezone"]),
    );

    const remove = command.commands.find((child) => child.name() === "delete");
    expect(remove?.registeredArguments.map((argument) => argument.name())).toEqual(["id"]);
  });

  it("requires cron cadence at the command boundary instead of accepting an incomplete create", () => {
    const command = createHeartbeatCommand();
    const create = command.commands.find((child) => child.name() === "create");
    const cron = create?.options.find((option) => option.long === "--cron");

    expect(cron?.mandatory).toBe(true);
    expect(cron?.description).toBe("Five-field cron cadence");
  });
});
