import { describe, expect, it } from "vitest";
import { resolveProjectName } from "../project/rename.js";
import { resolveProjectPath } from "../project/create.js";
import { toProjectRow } from "../project/shared.js";
import { resolveWorkspaceTitle } from "../workspace/rename.js";
import { toWorkspaceRow } from "../workspace/shared.js";
import { WorkspaceDescriptorPayloadSchema } from "@getpaseo/protocol/messages";

describe("project and workspace CLI parsing", () => {
  it("normalizes project names and explicit project paths", () => {
    expect(resolveProjectName({ name: "  Product  " })).toBe("Product");
    expect(resolveProjectName({ reset: true })).toBeNull();
    expect(resolveProjectPath({ cwd: "/repo", pathArg: "src" })).toBe("/repo/src");
    expect(
      resolveProjectPath({ cwd: "/repo", pathArg: "/remote/src", daemonTarget: "host:1" }),
    ).toBe("/remote/src");
  });

  it("returns actionable errors for empty or conflicting rename input", () => {
    expect(() => resolveProjectName({ name: "  " })).toThrow(
      expect.objectContaining({ code: "MISSING_NAME" }),
    );
    expect(() => resolveProjectName({ name: "x", reset: true })).toThrow(
      expect.objectContaining({ code: "INVALID_OPTIONS" }),
    );
    expect(() => resolveWorkspaceTitle({ title: "x", reset: true })).toThrow(
      expect.objectContaining({ code: "INVALID_OPTIONS" }),
    );
  });

  it("projects daemon descriptors into user-facing rows", () => {
    expect(
      toProjectRow({
        projectId: "p1",
        projectDisplayName: "Repo",
        projectKind: "git",
        projectRootPath: "/repo",
      }),
    ).toEqual({ projectId: "p1", name: "Repo", kind: "git", path: "/repo" });
    const workspace = WorkspaceDescriptorPayloadSchema.parse({
      id: "w1",
      projectId: "p1",
      projectDisplayName: "Repo",
      projectRootPath: "/repo",
      projectKind: "git",
      workspaceKind: "worktree",
      name: "feature",
      workspaceDirectory: "/repo-feature",
      background: true,
      status: "running",
      activityAt: null,
      diffStat: null,
    });
    expect(toWorkspaceRow(workspace)).toEqual({
      workspaceId: "w1",
      project: "Repo",
      name: "feature",
      isolation: "worktree",
      cwd: "/repo-feature",
      background: true,
      status: "running",
    });
  });
});
