import { describe, expect, test } from "vitest";
import { mergeNotes, type HostNote } from "./notes-model";

function note(noteId: string, overrides: Partial<HostNote> = {}): HostNote {
  return {
    serverId: "srv_default",
    hostLabel: "Default host",
    projectId: "project_default",
    projectName: "Default project",
    title: null,
    text: `Body for ${noteId}`,
    comment: null,
    source: { workspaceId: null, agentId: null },
    createdAt: "2026-05-01T00:00:00.000Z",
    updatedAt: "2026-05-03T00:00:00.000Z",
    ...overrides,
    noteId,
  };
}

describe("notes workflow data processing", () => {
  test("mergeNotes applies timestamp and host tie-breakers without mutating host responses", () => {
    const input = [
      note("z", { serverId: "srv_b", hostLabel: "Beta", createdAt: "2026-05-02T00:00:00.000Z" }),
      note("old", { updatedAt: "2026-05-02T00:00:00.000Z", createdAt: "2026-05-04T00:00:00.000Z" }),
      note("c", { serverId: "srv_a", hostLabel: "Alpha", createdAt: "2026-05-03T00:00:00.000Z" }),
      note("a", { serverId: "srv_a", hostLabel: "Alpha", createdAt: "2026-05-02T00:00:00.000Z" }),
      note("b", { serverId: "srv_a", hostLabel: "Alpha", createdAt: "2026-05-03T00:00:00.000Z" }),
    ];
    const inputOrder = input.map((entry) => entry.noteId);

    const merged = mergeNotes(input);

    expect(merged.map((entry) => entry.noteId)).toEqual(["b", "c", "a", "z", "old"]);
    expect(merged.map((entry) => [entry.noteId, entry.serverId, entry.hostLabel])).toEqual([
      ["b", "srv_a", "Alpha"],
      ["c", "srv_a", "Alpha"],
      ["a", "srv_a", "Alpha"],
      ["z", "srv_b", "Beta"],
      ["old", "srv_default", "Default host"],
    ]);
    expect(input.map((entry) => entry.noteId)).toEqual(inputOrder);
    expect(merged).not.toBe(input);
  });
});
