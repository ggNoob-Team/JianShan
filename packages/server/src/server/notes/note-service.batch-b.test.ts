import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { NoteService } from "./note-service.js";

const homes: string[] = [];

afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => removeTempDir(home)));
});

describe("note service legacy and ordering behavior", () => {
  test("imports legacy entries and drops an already-organized body", async () => {
    const home = await createTempDir("paseo-note-service-batch-b-", { cleanup: "manual" });
    homes.push(home);
    await mkdir(path.join(home, "notes"), { recursive: true });
    await writeFile(
      path.join(home, "notes", "project-legacy.json"),
      JSON.stringify({
        projectId: "project/legacy",
        body: "organized copy",
        bodyUpdatedAt: "2026-12-28T02:00:00.000Z",
        entries: [
          {
            entryId: "entry-1",
            createdAt: "2026-12-28T01:00:00.000Z",
            text: "captured text",
            comment: "comment",
            source: { workspaceId: "workspace-a", agentId: null },
            organizedAt: "2026-12-28T01:30:00.000Z",
          },
        ],
        updatedAt: "2026-12-28T02:00:00.000Z",
      }),
    );
    const service = new NoteService({
      paseoHome: home,
      projectRegistry: {
        list: async () => [],
        get: async () => null,
      },
    });

    await expect(service.list()).resolves.toEqual([
      {
        noteId: "entry-1",
        projectId: "project/legacy",
        projectName: "project/legacy",
        title: null,
        text: "captured text",
        comment: "comment",
        source: { workspaceId: "workspace-a", agentId: null },
        createdAt: "2026-12-28T01:00:00.000Z",
        updatedAt: "2026-12-28T01:30:00.000Z",
      },
    ]);
  });

  test("returns the final project payload before removal and null after the last delete", async () => {
    const home = await createTempDir("paseo-note-legacy-delete-", { cleanup: "manual" });
    homes.push(home);
    const service = new NoteService({
      paseoHome: home,
      projectRegistry: {
        list: async () => [],
        get: async () => null,
      },
    });
    const created = await service.createForLegacyAppend({
      projectId: "project-a",
      text: "first",
      comment: "keep",
    });
    const entryId = created.entries[0]?.entryId ?? "missing";
    expect(entryId).toBe(created.entries[0]?.entryId);
    await expect(
      service.deleteForLegacyEntry({ projectId: "project-a", entryId }),
    ).resolves.toBeNull();
    await expect(service.getProjectNotes("project-a")).resolves.toMatchObject({
      projectId: "project-a",
      entries: [],
      body: "",
    });
  });
});
