import { describe, expect, it } from "vitest";
import { resolveTerminalId, toTerminalCommandError } from "./shared.js";

describe("terminal identifier and error behavior", () => {
  const client = {
    terminals: {
      list: async () => ({
        entries: [
          { id: "abc12345", name: "Compile" },
          { id: "def67890", name: "Build worker" },
        ],
      }),
    },
  };
  const ambiguousClient = {
    terminals: {
      list: async () => ({
        entries: [
          { id: "build-111", name: "Compile" },
          { id: "build-222", name: "Deploy" },
        ],
      }),
    },
  };

  async function resolve(id: string, source = client): Promise<string | null> {
    return Reflect.apply(resolveTerminalId, undefined, [source, id]);
  }

  it("resolves exact ids, unique prefixes, exact names, and partial names", async () => {
    await expect(resolve("abc12345")).resolves.toBe("abc12345");
    await expect(resolve("def6")).resolves.toBe("def67890");
    await expect(resolve("compile")).resolves.toBe("abc12345");
    await expect(resolve("build worker")).resolves.toBe("def67890");
  });

  it("returns no id for an ambiguous prefix and missing identifier", async () => {
    await expect(resolve("build", ambiguousClient)).resolves.toBeNull();
    await expect(resolve("missing")).resolves.toBeNull();
    expect(
      toTerminalCommandError("TERMINAL_FAILED", "capture terminal", new Error("gone")),
    ).toEqual({ code: "TERMINAL_FAILED", message: "Failed to capture terminal: gone" });
    expect(
      toTerminalCommandError("TERMINAL_FAILED", "kill terminal", {
        code: "RPC",
        message: "denied",
      }),
    ).toEqual({ code: "RPC", message: "denied" });
  });
});
