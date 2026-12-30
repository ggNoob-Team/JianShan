import { describe, expect, it } from "vitest";
import { defaultFileState, fileStateForFilesView, fileStateSchema } from "./state";

describe("file panel state", () => {
  it("provides distinct defaults for the ordinary and files views", () => {
    expect(defaultFileState).toEqual({ treeVisible: false });
    expect(fileStateForFilesView).toEqual({ treeVisible: true });
  });

  it("accepts optional tree width while rejecting unknown state", () => {
    expect(fileStateSchema.parse({ treeVisible: true, treeWidth: 320 })).toEqual({
      treeVisible: true,
      treeWidth: 320,
    });
    expect(fileStateSchema.safeParse({ treeVisible: true, unknown: true }).success).toBe(false);
  });

  it("requires the visibility flag", () => {
    expect(fileStateSchema.safeParse({ treeWidth: 320 }).success).toBe(false);
  });
});
