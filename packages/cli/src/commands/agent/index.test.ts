import { describe, expect, it } from "vitest";
import { createAgentCommand } from "./index.js";

describe("createAgentCommand", () => {
  it("registers every agent operation in the documented order", () => {
    const command = createAgentCommand();

    expect(command.name()).toBe("agent");
    expect(command.description()).toBe("Manage agents (advanced operations)");
    expect(command.commands.map((child) => child.name())).toEqual([
      "ls",
      "run",
      "import",
      "attach",
      "logs",
      "open",
      "fork",
      "stop",
      "delete",
      "send",
      "inspect",
      "wait",
      "mode",
      "archive",
      "reload",
      "detach",
      "update",
    ]);
  });

  it("keeps required arguments and repeatable update labels on the command tree", () => {
    const command = createAgentCommand();
    const find = (name: string) => command.commands.find((child) => child.name() === name);

    expect(find("archive")?.registeredArguments.map((argument) => argument.name())).toEqual(["id"]);
    expect(find("attach")?.registeredArguments.map((argument) => argument.name())).toEqual(["id"]);
    expect(find("update")?.options.map((option) => option.long)).toContain("--label");
    expect(find("run")?.options.map((option) => option.long)).toContain("--new-workspace");
    expect(find("mode")?.options.map((option) => option.long)).toContain("--list");
  });
});
