import { describe, expect, it } from "vitest";
import { resolveNewWorkspaceIsolation } from "./new-workspace/isolation";

describe("new workspace screen isolation recovery", () => {
  it("forces local checkout when the host cannot create worktrees", () => {
    expect(
      resolveNewWorkspaceIsolation({
        supportsMultiplicity: true,
        worktreeSupport: "unsupported",
        selectedIsolation: "worktree",
      }),
    ).toEqual({
      isolation: "local",
      availableIsolations: ["local"],
      showIsolationField: true,
      showRefPicker: false,
    });
  });

  it("recovers an invalid selection to the default worktree mode", () => {
    expect(
      resolveNewWorkspaceIsolation({
        supportsMultiplicity: false,
        worktreeSupport: "unknown",
        selectedIsolation: "local",
      }),
    ).toEqual({
      isolation: "worktree",
      availableIsolations: ["worktree"],
      showIsolationField: true,
      showRefPicker: true,
    });
  });
});
