import { describe, expect, it } from "vitest";
import { MissingCheckoutTargetError } from "./resolve-worktree-creation-intent.js";
import { BranchAlreadyCheckedOutError, UnknownBranchError } from "../utils/worktree.js";
import { toWorktreeRequestError, WorktreeRequestError } from "./worktree-errors.js";

describe("worktree request error mapping", () => {
  it("maps domain errors to stable request codes", () => {
    expect(toWorktreeRequestError(new BranchAlreadyCheckedOutError("feature"))).toMatchObject({
      code: "branch_already_checked_out",
    });
    expect(toWorktreeRequestError(new MissingCheckoutTargetError())).toMatchObject({
      code: "missing_checkout_target",
    });
    expect(
      toWorktreeRequestError(new UnknownBranchError({ branchName: "missing", cwd: "/repo" })),
    ).toMatchObject({ code: "unknown_branch" });
  });

  it("wraps unknown failures without losing the message", () => {
    const error = toWorktreeRequestError(new Error("failed"));
    expect(error).toBeInstanceOf(WorktreeRequestError);
    expect(error).toMatchObject({
      name: "WorktreeRequestError",
      code: "unknown",
      message: "failed",
    });
    expect(toWorktreeRequestError("bad")).toMatchObject({ code: "unknown", message: "bad" });
  });
});
