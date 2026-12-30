import { createTempDir, removeTempDir } from "../test-utils/temp-dir.js";
import { readFile } from "node:fs/promises";
import path from "node:path";
import pino from "pino";
import { describe, expect, test } from "vitest";
import {
  createPersistedWorkspaceRecord,
  FileBackedWorkspaceRegistry,
} from "./workspace-registry.js";

const logger = pino({ level: "silent" });

describe("file-backed workspace registry behavior", () => {
  test("publishes workspace lifecycle mutations and reloads normalized records", async () => {
    const root = await createTempDir("paseo-workspace-registry-batch-b-");
    try {
      const filePath = path.join(root, "workspaces.json");
      const registry = new FileBackedWorkspaceRegistry(filePath, logger);
      const mutations: string[] = [];
      const unsubscribe = registry.subscribeToMutations((mutation) => {
        mutations.push(`${mutation.kind}:${mutation.workspaceId}`);
      });
      const workspace = createPersistedWorkspaceRecord({
        workspaceId: "workspace-a",
        projectId: "project-a",
        cwd: "/tmp/project-a",
        kind: "directory",
        displayName: "Directory",
        createdAt: "2026-12-28T00:00:00.000Z",
        updatedAt: "2026-12-28T00:00:00.000Z",
        labels: ["one"],
        background: true,
      });

      await registry.upsert(workspace, { expectsInitialAgent: true });
      await registry.update(workspace.workspaceId, (current) => ({
        ...current,
        title: "Pinned title",
        updatedAt: "2026-12-28T01:00:00.000Z",
      }));
      await registry.archive(workspace.workspaceId, "2026-12-28T02:00:00.000Z", {
        autoArchivedChangeRequestUrl: "https://forge.example/merge/1",
      });
      await registry.archive(workspace.workspaceId, "2026-12-28T03:00:00.000Z");

      expect(mutations).toEqual([
        "upsert:workspace-a",
        "upsert:workspace-a",
        "archive:workspace-a",
      ]);
      expect(await registry.get("workspace-a")).toMatchObject({
        title: "Pinned title",
        archivedAt: "2026-12-28T02:00:00.000Z",
        autoArchivedChangeRequestUrl: "https://forge.example/merge/1",
        background: true,
      });
      unsubscribe();

      const reloaded = new FileBackedWorkspaceRegistry(filePath, logger);
      await reloaded.initialize();
      expect(await reloaded.get("workspace-a")).toEqual(await registry.get("workspace-a"));
      expect(JSON.parse(await readFile(filePath, "utf8"))).toHaveLength(1);
    } finally {
      await removeTempDir(root);
    }
  });

  test("commits a staged label mutation through all persistence hooks", async () => {
    const root = await createTempDir("paseo-workspace-label-commit-");
    try {
      const registry = new FileBackedWorkspaceRegistry(path.join(root, "workspaces.json"), logger);
      const original = createPersistedWorkspaceRecord({
        workspaceId: "workspace-b",
        projectId: "project-b",
        cwd: "/tmp/project-b",
        kind: "local_checkout",
        displayName: "main",
        createdAt: "2026-12-28T00:00:00.000Z",
        updatedAt: "2026-12-28T00:00:00.000Z",
      });
      await registry.upsert(original);
      const calls: string[] = [];
      const result = await registry.commitWorkspaceLabelMutation({
        stage: (records) => ({
          updates: [
            {
              ...records.get("workspace-b")!,
              title: "Renamed",
              updatedAt: "2026-12-28T04:00:00.000Z",
            },
          ],
          result: "saved",
          forcePersist: false,
        }),
        beforeWorkspaceWrite: async () => {
          calls.push("before");
        },
        afterWorkspaceWrite: async () => {
          calls.push("after-write");
        },
        afterCommit: () => calls.push("after-commit"),
      });

      expect(result).toBe("saved");
      expect(calls).toEqual(["before", "after-write", "after-commit"]);
      expect(await registry.get("workspace-b")).toMatchObject({ title: "Renamed" });
    } finally {
      await removeTempDir(root);
    }
  });

  test("blocks all later mutations after a restart boundary is declared", async () => {
    const root = await createTempDir("paseo-workspace-registry-frozen-");
    try {
      const registry = new FileBackedWorkspaceRegistry(path.join(root, "workspaces.json"), logger);
      registry.blockAllMutationsUntilRestart();
      await expect(
        registry.upsert(
          createPersistedWorkspaceRecord({
            workspaceId: "workspace-c",
            projectId: "project-c",
            cwd: "/tmp/project-c",
            kind: "directory",
            displayName: "c",
            createdAt: "2026-12-28T00:00:00.000Z",
            updatedAt: "2026-12-28T00:00:00.000Z",
          }),
        ),
      ).rejects.toThrow("Workspace registry mutations are blocked until daemon restart");
    } finally {
      await removeTempDir(root);
    }
  });
});
