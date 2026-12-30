import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { access } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { NoteStore } from "./note-store.js";

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => removeTempDir(root))));

async function storeFixture() {
  const root = await createTempDir("paseo-notes-additional-", { cleanup: "manual" });
  roots.push(root);
  return { root, store: new NoteStore(root) };
}

describe("note store edge behavior", () => {
  it("returns null or false for missing updates and deletes", async () => {
    const { store } = await storeFixture();
    await expect(
      store.update({ projectId: "missing", noteId: "missing", text: "x" }),
    ).resolves.toBeNull();
    await expect(store.delete({ projectId: "missing", noteId: "missing" })).resolves.toBe(false);
  });

  it("sanitizes project filenames while preserving the project id in records", async () => {
    const { root, store } = await storeFixture();
    const note = await store.create({ projectId: "team/project:one", text: "captured" });
    expect(note.projectId).toBe("team/project:one");
    await expect(
      access(path.join(root, "notes", "team-project-one.json")),
    ).resolves.toBeUndefined();
  });
});
