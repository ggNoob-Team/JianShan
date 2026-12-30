import { describe, expect, test } from "vitest";

import { WorkspaceArchiveOperations } from "./workspace-archive-operations.js";
import { WorkspaceArchiveCanceledError } from "./workspace-archive-service.js";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("WorkspaceArchiveOperations upstream behavior", () => {
  test("keeps archive timestamps until every duplicate archiving scope is released", () => {
    const operations = new WorkspaceArchiveOperations();

    operations.markArchiving(["workspace-a", "workspace-b"], "2026-12-29T01:00:00.000Z");
    operations.markArchiving(["workspace-a"], "2026-12-29T02:00:00.000Z");

    expect(operations.getArchivingAt("workspace-a")).toBe("2026-12-29T01:00:00.000Z");
    expect(operations.getArchivingAt("workspace-b")).toBe("2026-12-29T01:00:00.000Z");
    expect(operations.getArchivingAt("workspace-missing")).toBeNull();

    operations.clearArchiving(["workspace-a", "workspace-missing"]);
    expect(operations.getArchivingAt("workspace-a")).toBe("2026-12-29T01:00:00.000Z");
    expect(operations.getArchivingAt("workspace-b")).toBe("2026-12-29T01:00:00.000Z");

    operations.clearArchiving(["workspace-a", "workspace-b"]);
    expect(operations.getArchivingAt("workspace-a")).toBeNull();
    expect(operations.getArchivingAt("workspace-b")).toBeNull();
  });

  test("restores after a canceled archive even when recovery fails, then releases the lane", async () => {
    const operations = new WorkspaceArchiveOperations();
    const archiveStarted = deferred();
    const archiveRelease = deferred();
    const restored: Array<string | undefined> = [];

    const archive = operations.archive("workspace", async (signal) => {
      archiveStarted.resolve();
      await archiveRelease.promise;
      if (signal.aborted) throw new WorkspaceArchiveCanceledError("archive-stamp");
      throw new Error("archive should have been canceled");
    });
    await archiveStarted.promise;

    const undo = operations.undo("workspace", async ({ archivedAt }) => {
      restored.push(archivedAt);
      throw new Error("restore failed");
    });
    archiveRelease.resolve();

    await expect(archive).resolves.toEqual({ kind: "canceled", archivedAt: "archive-stamp" });
    await expect(undo).rejects.toThrow("restore failed");
    expect(restored).toEqual(["archive-stamp"]);

    await expect(
      operations.archive("workspace", async () => ({
        status: "archived" as const,
        archivedAt: "2026-12-29T03:00:00.000Z",
        archivedAgentIds: [],
        archivedWorkspaceIds: ["workspace"],
        removedDirectory: false,
      })),
    ).resolves.toMatchObject({ kind: "archived" });
  });

  test("reports queued recovery without waiting for an archive timeout", async () => {
    const operations = new WorkspaceArchiveOperations();
    const archiveRelease = deferred();
    const archive = operations.archive("workspace", async () => {
      await archiveRelease.promise;
      return {
        status: "archived" as const,
        archivedAt: "2026-12-29T04:00:00.000Z",
        archivedAgentIds: [],
        archivedWorkspaceIds: ["workspace"],
        removedDirectory: false,
      };
    });
    const undo = operations.undo("workspace", async () => {});

    await expect(operations.waitForPendingRecovery("workspace")).resolves.toBe("queued");

    archiveRelease.resolve();
    await Promise.all([archive, undo]);
    await expect(operations.waitForPendingRecovery("workspace")).resolves.toBe("none");
  });

  test("releases an overlapping backing gate after its callback rejects", async () => {
    const operations = new WorkspaceArchiveOperations();
    const firstStarted = deferred();
    const firstRelease = deferred();
    let secondStarted = false;

    const first = operations.withBacking("/tmp/paseo/workspaces/ws", async () => {
      firstStarted.resolve();
      await firstRelease.promise;
      throw new Error("checkout removal failed");
    });
    await firstStarted.promise;

    const second = operations.withBacking("/tmp/paseo/workspaces/ws/child", async () => {
      secondStarted = true;
      return "released";
    });
    await Promise.resolve();
    expect(secondStarted).toBe(false);

    firstRelease.resolve();
    await expect(first).rejects.toThrow("checkout removal failed");
    await expect(second).resolves.toBe("released");
    expect(secondStarted).toBe(true);
  });
});
