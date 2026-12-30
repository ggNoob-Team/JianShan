import { describe, expect, it } from "vitest";
import { createWorktreeCommand } from "./index.js";
import { resolveRepositoryDirectory } from "./repository-directory.js";

describe("worktree command registration", () => {
  it("registers list, create, and archive operations", () => {
    const command = createWorktreeCommand();

    expect(command.name()).toBe("worktree");
    expect(command.commands.map((child) => child.name())).toEqual(["ls", "create", "archive"]);
  });

  it("exposes repository selection on each operation", () => {
    const command = createWorktreeCommand();

    for (const child of command.commands) {
      expect(child.options.map((option) => option.long)).toContain("--cwd");
    }
  });
});

describe("resolveRepositoryDirectory", () => {
  it("preserves an endpoint cwd exactly", () => {
    expect(
      resolveRepositoryDirectory({
        cwd: "relative/repository",
        daemonTarget: { kind: "endpoint", host: "example.test:6767" },
      }),
    ).toBe("relative/repository");
  });

  it("resolves a local instance cwd to an absolute path", () => {
    expect(
      resolveRepositoryDirectory({
        cwd: "relative/repository",
        daemonTarget: { kind: "instance", home: "/tmp/paseo-home" },
      }),
    ).toBe(`${process.cwd()}/relative/repository`);
  });
});
