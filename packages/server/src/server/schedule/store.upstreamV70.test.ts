import { describe, expect, test } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { ScheduleStore } from "./store.js";
import type { StoredSchedule } from "@getpaseo/protocol/schedule/types";

function schedule(): Omit<StoredSchedule, "id"> {
  return {
    name: "Nightly",
    prompt: "Review the queue",
    cadence: { type: "every", everyMs: 60_000 },
    target: { type: "new-agent", config: { provider: "codex", cwd: "/repo" } },
    status: "active",
    createdAt: "2026-12-29T00:00:00.000Z",
    updatedAt: "2026-12-29T00:00:00.000Z",
    nextRunAt: "2026-12-29T00:01:00.000Z",
    lastRunAt: null,
    pausedAt: null,
    expiresAt: null,
    maxRuns: null,
    runs: [],
  };
}

describe("schedule store upstream V70", () => {
  test("persists active indexes, clones returned state, and removes active status after update", async () => {
    const root = await createTempDir("schedule-store-upstream-v70-");
    try {
      const store = new ScheduleStore(root, createTestLogger());
      const created = await store.create(schedule());
      const active = await store.listActive();
      expect(active).toEqual([created]);
      active[0]!.prompt = "mutated caller copy";
      expect((await store.get(created.id))?.prompt).toBe("Review the queue");

      const completed = await store.update(created.id, (current) => ({
        ...current,
        status: "completed",
        nextRunAt: null,
        updatedAt: "2026-12-29T00:02:00.000Z",
      }));
      expect(completed?.status).toBe("completed");
      expect(await store.listActive()).toEqual([]);
    } finally {
      await removeTempDir(root);
    }
  });

  test("serializes concurrent updates and rejects an attempted id change without corrupting disk", async () => {
    const root = await createTempDir("schedule-store-upstream-v70-");
    try {
      const store = new ScheduleStore(root, createTestLogger());
      const created = await store.create(schedule());
      const first = store.update(created.id, async (current) => {
        await Promise.resolve();
        return { ...current, prompt: "first" };
      });
      const second = store.update(created.id, (current) => ({ ...current, prompt: "second" }));
      await Promise.all([first, second]);
      expect((await store.get(created.id))?.prompt).toBe("second");
      await expect(
        store.update(created.id, (current) => ({ ...current, id: "different-id" })),
      ).rejects.toThrow("Schedule update cannot change id");
      expect((await store.get(created.id))?.prompt).toBe("second");
    } finally {
      await removeTempDir(root);
    }
  });
});
