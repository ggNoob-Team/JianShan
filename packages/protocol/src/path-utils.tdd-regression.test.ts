import { describe, expect, it } from "vitest";
import { stripCwdPrefix } from "./path-utils.js";

describe("stripCwdPrefix", () => {
  it("strips a normalized cwd prefix from a child path", () => {
    expect(stripCwdPrefix("/workspace/project/src/index.ts", "/workspace/project")).toBe(
      "src/index.ts",
    );
    expect(stripCwdPrefix("/workspace/project", "/workspace/project")).toBe(".");
  });

  it("handles Windows separators and trailing cwd separators", () => {
    expect(stripCwdPrefix("C:\\repo\\src\\index.ts", "C:\\repo\\")).toBe("src/index.ts");
    expect(stripCwdPrefix("C:/repo", "C:\\repo\\")).toBe(".");
  });

  it("leaves unmatched, empty, and parent paths unchanged", () => {
    expect(stripCwdPrefix("/workspace/projected/file.ts", "/workspace/project")).toBe(
      "/workspace/projected/file.ts",
    );
    expect(stripCwdPrefix("/workspace/file.ts", "/workspace/project")).toBe("/workspace/file.ts");
    expect(stripCwdPrefix("", "/workspace/project")).toBe("");
    expect(stripCwdPrefix("file.ts")).toBe("file.ts");
  });
});
