import { describe, expect, it } from "vitest";
import { createPermitCommand } from "./index.js";

describe("createPermitCommand", () => {
  it("registers listing and response commands", () => {
    const command = createPermitCommand();

    expect(command.name()).toBe("permit");
    expect(command.description()).toBe("Manage permission requests");
    expect(command.commands.map((child) => child.name())).toEqual(["ls", "allow", "deny"]);
  });

  it("keeps permission response arguments and options distinct", () => {
    const command = createPermitCommand();
    const allow = command.commands.find((child) => child.name() === "allow");
    const deny = command.commands.find((child) => child.name() === "deny");

    expect(allow?.registeredArguments.map((argument) => argument.name())).toEqual([
      "agent",
      "req_id",
    ]);
    expect(deny?.registeredArguments.map((argument) => argument.name())).toEqual([
      "agent",
      "req_id",
    ]);
    expect(allow?.options.map((option) => option.long)).toEqual(
      expect.arrayContaining(["--all", "--input"]),
    );
    expect(deny?.options.map((option) => option.long)).toEqual(
      expect.arrayContaining(["--all", "--message", "--interrupt"]),
    );
  });
});
