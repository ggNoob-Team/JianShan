/** @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NoteRecordPayload } from "@getpaseo/protocol/messages";
import { notesListQueryKey, useNoteActions } from "./use-notes";
import type { HostNote } from "./notes-model";

const runtime = vi.hoisted(() => ({
  client: {
    createNote: vi.fn(),
    updateNote: vi.fn(),
    deleteNote: vi.fn(),
  },
}));

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: (serverId: string) => (serverId === "host-a" ? runtime.client : null),
  }),
  useHosts: () => [],
}));
vi.mock("@/i18n/i18next", () => ({ i18n: { t: (key: string) => key } }));
vi.mock("@/data/query", () => ({ useFetchQueries: () => [] }));
vi.mock("@/runtime/host-features", () => ({ useHostFeatureMap: () => new Map() }));

function wrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client: queryClient }, children);
  };
}

function note(overrides: Partial<NoteRecordPayload> = {}): NoteRecordPayload {
  return {
    noteId: "note-1",
    projectId: "project-1",
    projectName: "Paseo",
    title: "Original",
    text: "Original text",
    comment: null,
    source: { workspaceId: null, agentId: null },
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function hostNote(record: NoteRecordPayload): HostNote {
  return { ...record, serverId: "host-a", hostLabel: "Host A" };
}

describe("useNoteActions lane V70h", () => {
  beforeEach(() => {
    for (const method of Object.values(runtime.client)) {
      method.mockReset();
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("creates and updates notes through one host and applies returned records to the visible cache", async () => {
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    queryClient.setQueryData(notesListQueryKey("host-a"), [note()]);
    const created = note({ noteId: "note-2", title: "Created", text: "Created text" });
    const updated = note({ title: "Updated", text: "Updated text", comment: "why" });
    runtime.client.createNote.mockResolvedValue(created);
    runtime.client.updateNote.mockResolvedValue(updated);
    const { result } = renderHook(() => useNoteActions("host-a"), {
      wrapper: wrapper(queryClient),
    });

    await result.current.createNote({
      projectId: "project-1",
      text: "Created text",
      title: "Created",
      source: { workspaceId: "workspace-1", agentId: "agent-1" },
    });
    expect(runtime.client.createNote).toHaveBeenCalledWith({
      projectId: "project-1",
      text: "Created text",
      title: "Created",
      source: { workspaceId: "workspace-1", agentId: "agent-1" },
    });
    expect(queryClient.getQueryData<NoteRecordPayload[]>(notesListQueryKey("host-a"))).toEqual([
      created,
      note(),
    ]);

    await result.current.updateNote(hostNote(created), {
      title: "Updated",
      text: "Updated text",
      comment: "why",
    });
    expect(runtime.client.updateNote).toHaveBeenCalledWith({
      noteId: "note-2",
      projectId: "project-1",
      title: "Updated",
      text: "Updated text",
      comment: "why",
    });
    expect(queryClient.getQueryData<NoteRecordPayload[]>(notesListQueryKey("host-a"))).toEqual([
      created,
      updated,
    ]);
  });

  it("keeps a failed create actionable and removes a note only after confirmed deletion", async () => {
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const existing = note();
    queryClient.setQueryData(notesListQueryKey("host-a"), [existing]);
    runtime.client.createNote.mockRejectedValueOnce(new Error("notes host rejected write"));
    runtime.client.deleteNote.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const { result } = renderHook(() => useNoteActions("host-a"), {
      wrapper: wrapper(queryClient),
    });

    await expect(
      result.current.createNote({ projectId: "project-1", text: "retry me" }),
    ).rejects.toThrow("notes host rejected write");
    await result.current.deleteNote(hostNote(existing));
    expect(queryClient.getQueryData<NoteRecordPayload[]>(notesListQueryKey("host-a"))).toEqual([
      existing,
    ]);
    await result.current.deleteNote(hostNote(existing));
    expect(queryClient.getQueryData<NoteRecordPayload[]>(notesListQueryKey("host-a"))).toEqual([]);
    expect(runtime.client.deleteNote).toHaveBeenNthCalledWith(1, {
      noteId: "note-1",
      projectId: "project-1",
    });
    await waitFor(() => expect(runtime.client.deleteNote).toHaveBeenCalledTimes(2));
  });

  it("rejects writes without a connected host before invoking a client", async () => {
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const { result } = renderHook(() => useNoteActions("missing-host"), {
      wrapper: wrapper(queryClient),
    });

    await expect(
      result.current.createNote({ projectId: "project-1", text: "offline" }),
    ).rejects.toThrow("workspace.terminal.hostDisconnected");
    expect(runtime.client.createNote).not.toHaveBeenCalled();
  });
});
