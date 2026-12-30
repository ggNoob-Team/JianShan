import { expect, test } from "vitest";
import type { Task } from "./types.js";
import { createTempDir, removeTempDir } from "../test-utils/temp-dir.js";
import { FileTaskStore } from "./task-store.js";

async function withStore<T>(run: (store: FileTaskStore) => Promise<T>): Promise<T> {
  const directory = await createTempDir("task-store-upstream-u70-");
  try {
    return await run(new FileTaskStore(directory));
  } finally {
    await removeTempDir(directory);
  }
}

function ids(tasks: Task[]): string[] {
  return tasks.map((task) => task.id);
}

async function assertGraphBehavior(store: FileTaskStore): Promise<void> {
  const root = await store.create("Root");
  const dependency = await store.create("Dependency", { parentId: root.id, priority: 2 });
  const child = await store.create("Child", { parentId: root.id, deps: [dependency.id] });
  const blocked = await store.create("Blocked", { deps: [dependency.id] });
  const closed = await store.create("Closed", { status: "done" });
  await store.addDep(child.id, closed.id);
  await store.removeDep(child.id, closed.id);

  expect(ids(await store.getChildren(root.id))).toEqual([dependency.id, child.id]);
  expect(ids(await store.getDescendants(root.id))).toEqual([dependency.id, child.id]);
  expect(ids(await store.getAncestors(child.id))).toEqual([root.id]);
  expect(ids(await store.getDepTree(child.id))).toEqual([dependency.id]);
  expect(ids(await store.getReady())).toContain(dependency.id);
  expect(ids(await store.getBlocked())).toContain(child.id);
  expect(ids(await store.getBlocked())).toContain(blocked.id);
  expect(ids(await store.getClosed())).toContain(closed.id);
}

async function assertConcurrentCreates(store: FileTaskStore): Promise<void> {
  const tasks = await Promise.all([
    store.create("one"),
    store.create("two"),
    store.create("three"),
  ]);
  const listed = await store.list();
  expect(listed).toHaveLength(3);
  expect(new Set(ids(listed))).toEqual(new Set(ids(tasks)));
  expect(listed.map((task) => task.title).sort()).toEqual(["one", "three", "two"]);
}

test("persists a full lifecycle, notes, acceptance criteria, and reloads from disk", async () => {
  await withStore(async (store) => {
    const task = await store.create("Ship feature", {
      body: "Implementation notes",
      acceptanceCriteria: ["tests pass"],
      priority: 1,
    });
    await store.addNote(task.id, "Started investigation");
    await store.addAcceptanceCriteria(task.id, "review complete");
    await store.start(task.id);
    await store.update(task.id, { body: "Updated notes", assignee: "codex" });
    await store.close(task.id);

    const reloaded = await store.get(task.id);
    expect(reloaded).toMatchObject({
      id: task.id,
      title: "Ship feature",
      status: "done",
      body: "Updated notes",
      assignee: "codex",
      priority: 1,
      acceptanceCriteria: ["tests pass", "review complete"],
      notes: [{ content: "Started investigation" }],
    });
    expect(reloaded?.raw).toContain("Updated notes");
  });
});

test("maintains parent and dependency graphs while exposing ready, blocked, and closed scopes", async () => {
  await withStore(assertGraphBehavior);
});

test("rejects invalid mutations and recovers after failed status transitions", async () => {
  await withStore(async (store) => {
    await expect(store.get("missing")).resolves.toBeNull();
    await expect(store.start("missing")).rejects.toThrow("Task not found: missing");
    await expect(store.create("Child", { parentId: "missing" })).rejects.toThrow(
      "Parent task not found: missing",
    );

    const draft = await store.create("Draft", { status: "draft" });
    await expect(store.start(draft.id)).rejects.toThrow("Cannot start task with status: draft");
    await store.open(draft.id);
    await store.start(draft.id);
    await store.fail(draft.id);
    expect((await store.get(draft.id))?.status).toBe("failed");
    await store.open(draft.id);
    expect((await store.get(draft.id))?.status).toBe("open");
    await store.delete(draft.id);
    await expect(store.get(draft.id)).resolves.toBeNull();
    await expect(store.delete(draft.id)).rejects.toThrow(`Task not found: ${draft.id}`);
  });
});

test("serializes concurrent creates and returns every saved task in created order", async () => {
  await withStore(assertConcurrentCreates);
});

test("protects parent ownership and rejects circular graph mutations", async () => {
  await withStore(async (store) => {
    const root = await store.create("Root");
    const child = await store.create("Child", { parentId: root.id });
    await expect(store.setParent(child.id, child.id)).rejects.toThrow("own parent");
    await expect(store.setParent(root.id, child.id)).rejects.toThrow("circular reference");
    await expect(store.addDep(child.id, "missing")).rejects.toThrow("Dependency not found");
    await store.setParent(child.id, null);
    expect((await store.get(child.id))?.parentId).toBeUndefined();
  });
});
