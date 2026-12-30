import { describe, expect, it, vi } from "vitest";
import {
  getProjectRemoveReadiness,
  removeProjectFromHosts,
  type ProjectRemoveProject,
} from "@/projects/project-remove";

const project: ProjectRemoveProject = {
  hosts: [
    { serverId: "host-a", projectId: "project-a" },
    { serverId: "host-b", projectId: "project-b" },
  ],
};

describe("sidebar project removal actions", () => {
  it("blocks the action when any project host lacks the remove capability", () => {
    const supportsProjectRemove = vi.fn((serverId: string) => serverId === "host-a");

    expect(getProjectRemoveReadiness({ project, supportsProjectRemove })).toEqual({
      kind: "needs_host_update",
      serverIds: ["host-b"],
    });
    expect(supportsProjectRemove).toHaveBeenCalledWith("host-a");
    expect(supportsProjectRemove).toHaveBeenCalledWith("host-b");
  });

  it("does not issue partial removal when one host is disconnected", async () => {
    const removeProject = vi.fn().mockResolvedValue(undefined);

    const outcome = await removeProjectFromHosts({
      targets: [
        { serverId: "host-a", projectId: "project-a" },
        { serverId: "host-b", projectId: "project-b" },
      ],
      getClient: (serverId) => (serverId === "host-a" ? { removeProject } : null),
    });

    expect(outcome).toEqual({ kind: "host_disconnected", serverIds: ["host-b"] });
    expect(removeProject).not.toHaveBeenCalled();
  });

  it("reports only the hosts whose removal calls reject", async () => {
    const removed = vi.fn().mockResolvedValue(undefined);
    const failed = vi.fn().mockRejectedValue(new Error("permission denied"));

    const outcome = await removeProjectFromHosts({
      targets: [
        { serverId: "host-a", projectId: "project-a" },
        { serverId: "host-b", projectId: "project-b" },
      ],
      getClient: (serverId) => ({ removeProject: serverId === "host-a" ? removed : failed }),
    });

    expect(outcome).toEqual({ kind: "failed", serverIds: ["host-b"], error: "permission denied" });
    expect(removed).toHaveBeenCalledWith("project-a");
    expect(failed).toHaveBeenCalledWith("project-b");
  });

  it("returns the target host order after every removal succeeds", async () => {
    const calls: string[] = [];
    const outcome = await removeProjectFromHosts({
      targets: [
        { serverId: "host-b", projectId: "project-b" },
        { serverId: "host-a", projectId: "project-a" },
      ],
      getClient: () => ({
        removeProject: async (projectId: string) => {
          calls.push(projectId);
          return { removedWorkspaceIds: [] };
        },
      }),
    });

    expect(outcome).toEqual({ kind: "removed", serverIds: ["host-b", "host-a"] });
    expect(calls).toEqual(["project-b", "project-a"]);
  });
});
