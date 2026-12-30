import { describe, expect, it } from "vitest";
import { WorkspaceDescriptorPayloadSchema } from "@getpaseo/protocol/messages";
import { render } from "../../output/render.js";
import { toWorkspaceRow, workspaceSchema, workspaceWithBackgroundSchema } from "./shared.js";

describe("workspace CLI rows", () => {
  function descriptor(input: {
    id: string;
    name: string;
    workspaceKind: "local_checkout" | "worktree";
    workspaceDirectory: string;
    background: boolean;
  }) {
    return WorkspaceDescriptorPayloadSchema.parse({
      id: input.id,
      projectId: "p1",
      projectDisplayName: "Paseo",
      projectRootPath: "/repo",
      projectKind: "git",
      workspaceKind: input.workspaceKind,
      name: input.name,
      workspaceDirectory: input.workspaceDirectory,
      background: input.background,
      status: "running",
      statusEnteredAt: null,
      activityAt: null,
      diffStat: null,
      scripts: [],
      gitRuntime: null,
      githubRuntime: null,
    });
  }

  it("distinguishes local and worktree isolation and preserves background state", () => {
    const row = toWorkspaceRow(
      descriptor({
        id: "w1",
        name: "main",
        workspaceKind: "local_checkout",
        workspaceDirectory: "/repo",
        background: false,
      }),
    );
    const background = toWorkspaceRow(
      descriptor({
        id: "w2",
        name: "feature",
        workspaceKind: "worktree",
        workspaceDirectory: "/repo-feature",
        background: true,
      }),
    );
    expect(row).toEqual({
      workspaceId: "w1",
      project: "Paseo",
      name: "main",
      isolation: "local",
      cwd: "/repo",
      background: false,
      status: "running",
    });
    expect(background.isolation).toBe("worktree");
    expect(
      render(
        { type: "list", data: [background], schema: workspaceWithBackgroundSchema },
        { noColor: true },
      ),
    ).toContain("yes");
    expect(
      render({ type: "list", data: [row], schema: workspaceSchema }, { noColor: true }),
    ).not.toContain("BACKGROUND");
  });
});
