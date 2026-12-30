import type { PersistedProjectRecord } from "./workspace-registry.js";
import { describe, expect, it } from "vitest";
import { resolveWorktreeSourceCwd } from "./workspace-source.js";

describe("worktree source resolution", () => {
  it("prefers an explicit cwd and expands a tilde", async () => {
    await expect(
      resolveWorktreeSourceCwd({ cwd: "~/repo" }, { get: async () => null }),
    ).resolves.not.toContain("~");
  });

  it("resolves a live project root and rejects missing or archived projects", async () => {
    const registry = {
      get: async (id: string): Promise<PersistedProjectRecord | null> =>
        id === "project-1"
          ? {
              projectId: "project-1",
              rootPath: "/repo",
              kind: "git",
              displayName: "repo",
              projectKey: null,
              customName: null,
              customIconRevision: null,
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
              archivedAt: null,
            }
          : null,
    };
    await expect(resolveWorktreeSourceCwd({ projectId: "project-1" }, registry)).resolves.toBe(
      "/repo",
    );
    await expect(resolveWorktreeSourceCwd({ projectId: "missing" }, registry)).rejects.toThrow(
      "Project not found: missing",
    );
    await expect(resolveWorktreeSourceCwd({}, registry)).rejects.toThrow(
      "cwd or projectId is required",
    );
  });
});
