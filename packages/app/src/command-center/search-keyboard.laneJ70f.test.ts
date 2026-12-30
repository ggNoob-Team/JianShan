import { describe, expect, it } from "vitest";
import { describeWorkspaceFilePath } from "./workspace-file-search-model";
import { moveActiveResultId, preserveActiveResultId, type CommandCenterResult } from "./results";

describe("command center keyboard and path model", () => {
  it("wraps arrow navigation and preserves only visible selections", () => {
    const results = [
      { kind: "file", id: "file:a", filePath: "a", title: "a", subtitle: "", run: () => undefined },
      { kind: "file", id: "file:b", filePath: "b", title: "b", subtitle: "", run: () => undefined },
    ] satisfies CommandCenterResult[];

    expect(moveActiveResultId(null, results, "next")).toBe("file:a");
    expect(moveActiveResultId(null, results, "previous")).toBe("file:b");
    expect(moveActiveResultId("file:b", results, "next")).toBe("file:a");
    expect(moveActiveResultId("file:a", results, "previous")).toBe("file:b");
    expect(moveActiveResultId("missing", [], "next")).toBeNull();
    expect(preserveActiveResultId("file:b", results)).toBe("file:b");
    expect(preserveActiveResultId("missing", results)).toBe("file:a");
    expect(preserveActiveResultId(null, [])).toBeNull();
  });

  it("normalizes Windows separators and preserves root-level file names", () => {
    expect(describeWorkspaceFilePath("README.md")).toEqual({
      path: "README.md",
      name: "README.md",
      directory: "",
    });
    expect(describeWorkspaceFilePath("C:\\repo\\src\\index.ts")).toEqual({
      path: "C:/repo/src/index.ts",
      name: "index.ts",
      directory: "C:/repo/src",
    });
  });
});
