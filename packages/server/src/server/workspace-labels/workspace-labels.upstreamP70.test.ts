import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import {
  createPersistedWorkspaceRecord,
  FileBackedWorkspaceRegistry,
} from "../workspace-registry.js";
import { createWorkspaceLabelService } from "./index.js";

describe("upstream workspace label persistence", () => {
  test("persists idempotent assignment, rename, and delete across service restarts", async () => {
    const paseoHome = await createTempDir("paseo-workspace-labels-upstreamP70-");
    try {
      const workspacePath = join(paseoHome, "projects", "workspaces.json");
      const registry = new FileBackedWorkspaceRegistry(workspacePath, createTestLogger());
      await registry.upsert(
        createPersistedWorkspaceRecord({
          workspaceId: "workspace-one",
          projectId: "project-one",
          cwd: "/tmp/offline-workspace",
          kind: "directory",
          displayName: "Offline workspace",
          createdAt: "2026-12-28T00:00:00.000Z",
          updatedAt: "2026-12-28T00:00:00.000Z",
        }),
      );
      const labels = createWorkspaceLabelService({ paseoHome, workspaceRegistry: registry });
      const changes: unknown[] = [];
      const subscription = await labels.subscribe({ onChange: (change) => changes.push(change) });

      await expect(
        labels.setAssignment({
          workspaceId: "workspace-one",
          label: { name: "  Priority  ", color: "red" },
          assigned: true,
        }),
      ).resolves.toEqual({
        label: { name: "Priority", color: "red" },
        workspaceLabels: ["Priority"],
      });
      await expect(
        labels.setAssignment({
          workspaceId: "workspace-one",
          label: { name: "priority", color: "sky" },
          assigned: true,
        }),
      ).resolves.toEqual({
        label: { name: "Priority", color: "red" },
        workspaceLabels: ["Priority"],
      });
      expect(changes).toHaveLength(1);

      await expect(
        labels.update({ name: "Priority", newName: "Urgent", color: "violet" }),
      ).resolves.toEqual({
        label: { name: "Urgent", color: "violet" },
        affectedWorkspaceCount: 1,
      });
      expect((await registry.get("workspace-one"))?.labels).toEqual(["Urgent"]);
      expect((await labels.list()).labels).toEqual([{ name: "Urgent", color: "violet" }]);

      subscription.unsubscribe();
      const restartedRegistry = new FileBackedWorkspaceRegistry(workspacePath, createTestLogger());
      const restarted = createWorkspaceLabelService({
        paseoHome,
        workspaceRegistry: restartedRegistry,
      });
      await expect(restarted.list()).resolves.toMatchObject({
        labels: [{ name: "Urgent", color: "violet" }],
      });
      await expect(restarted.delete("urgent")).resolves.toEqual({ affectedWorkspaceCount: 1 });
      expect((await restartedRegistry.get("workspace-one"))?.labels).toBeUndefined();
      await expect(restarted.list()).resolves.toMatchObject({ labels: [] });
    } finally {
      await removeTempDir(paseoHome);
    }
  });
});
