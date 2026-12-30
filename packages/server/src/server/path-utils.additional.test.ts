import { describe, expect, it } from "vitest";
import {
  assertAbsolutePath,
  expandUserPath,
  isSameOrDescendantPath,
  resolvePathFromBase,
} from "./path-utils.js";

describe("server path helpers", () => {
  it("accepts POSIX and Windows absolute paths but rejects relative paths", () => {
    expect(() => assertAbsolutePath("/repo")).not.toThrow();
    expect(() => assertAbsolutePath("C:\\repo")).not.toThrow();
    expect(() => assertAbsolutePath("repo")).toThrow("cwd must be absolute path");
  });

  it("resolves tilde and relative paths from the requested base", () => {
    expect(expandUserPath("~/project")).not.toContain("~");
    expect(resolvePathFromBase("/repo", "src/index.ts")).toBe("/repo/src/index.ts");
    expect(resolvePathFromBase("/repo", " ~/project ")).toBe("/repo/ ~/project ");
  });

  it("compares descendant paths without treating a sibling prefix as a child", () => {
    expect(isSameOrDescendantPath("/repo", "/repo")).toBe(true);
    expect(isSameOrDescendantPath("/repo", "/repo/src/file.ts")).toBe(true);
    expect(isSameOrDescendantPath("/repo", "/repository/file.ts")).toBe(false);
    expect(isSameOrDescendantPath("C:\\Repo", "c:/repo/src")).toBe(false);
  });
});
