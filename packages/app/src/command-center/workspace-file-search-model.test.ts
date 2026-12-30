import { describe, expect, it } from "vitest";
import { describeWorkspaceFilePath } from "./workspace-file-search-model";

describe("workspace file search path descriptions", () => {
  it("normalizes Windows separators and splits the final filename", () => {
    expect(describeWorkspaceFilePath("src\\components\\Button.tsx")).toEqual({
      path: "src/components/Button.tsx",
      name: "Button.tsx",
      directory: "src/components",
    });
  });

  it("keeps a root file's directory as the empty string", () => {
    expect(describeWorkspaceFilePath("README.md")).toEqual({
      path: "README.md",
      name: "README.md",
      directory: "",
    });
  });

  it("preserves a leading root separator in the directory", () => {
    expect(describeWorkspaceFilePath("/repo/app.ts")).toEqual({
      path: "/repo/app.ts",
      name: "app.ts",
      directory: "/repo",
    });
  });
});
