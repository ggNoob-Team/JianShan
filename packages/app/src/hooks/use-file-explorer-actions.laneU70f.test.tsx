/** @vitest-environment jsdom */

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { workspaceRef, type WorkspaceRef } from "@/workspace/ref";

const workspace: WorkspaceRef = workspaceRef("server1", "ws-1");

const mocks = vi.hoisted(() => {
  const client = {
    listDirectory: vi.fn(),
    uploadFileEntry: vi.fn(),
    requestFileEntryUploadStatus: vi.fn(),
    createFileEntry: vi.fn(),
    renameFileEntry: vi.fn(),
    duplicateFileEntry: vi.fn(),
    deleteFileEntry: vi.fn(),
  };
  const sessionState = {
    sessions: {
      server1: {
        client,
        fileExplorer: new Map<string, unknown>(),
        agentStreamTail: new Map(),
        agentStreamHead: new Map(),
      },
    },
  };
  const setFileExplorer = vi.fn();
  const panelState = {
    explorerShowHiddenFiles: false,
    toggleExplorerShowHiddenFiles: vi.fn(),
    setExpandedPathsForWorkspace: vi.fn(),
  };
  return { client, sessionState, setFileExplorer, panelState, revealExplorerDirectory: vi.fn() };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => undefined },
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: Object.assign(
    (
      selector: (
        state: typeof mocks.sessionState & { setFileExplorer: typeof mocks.setFileExplorer },
      ) => unknown,
    ) => selector({ ...mocks.sessionState, setFileExplorer: mocks.setFileExplorer }),
    {
      getState: () => ({ ...mocks.sessionState, setFileExplorer: mocks.setFileExplorer }),
    },
  ),
}));
vi.mock("@/stores/panel-store", () => ({
  usePanelStore: {
    getState: () => ({
      ...mocks.panelState,
      DEFAULT_SIDEBAR_WIDTH: 320,
    }),
  },
  DEFAULT_SIDEBAR_WIDTH: 320,
}));
vi.mock("@/file-explorer/tree", () => ({
  revealExplorerDirectory: mocks.revealExplorerDirectory,
}));

import { useFileExplorerActions } from "./use-file-explorer-actions";

const directory = {
  path: "src",
  entries: [
    { name: "index.ts", path: "src/index.ts", kind: "file" as const, size: 12, modifiedAt: "now" },
  ],
};

function stateFor() {
  return mocks.sessionState.sessions.server1.fileExplorer as Map<
    string,
    {
      directories: Map<string, typeof directory>;
      isLoading: boolean;
      lastError: string | null;
      pendingRequest: { path: string; mode: "list" } | null;
      currentPath: string;
      history: string[];
      lastVisitedPath: string;
      selectedEntryPath: string | null;
    }
  >;
}

beforeEach(() => {
  mocks.setFileExplorer.mockImplementation(
    (_serverId: string, updater: (prev: Map<string, unknown>) => Map<string, unknown>) => {
      mocks.sessionState.sessions.server1.fileExplorer = updater(
        mocks.sessionState.sessions.server1.fileExplorer,
      );
    },
  );
  mocks.client.listDirectory.mockReset().mockResolvedValue(directory);
  mocks.client.uploadFileEntry.mockReset().mockResolvedValue({ success: true });
  mocks.client.requestFileEntryUploadStatus.mockReset().mockResolvedValue({ receivedBytes: 3 });
  mocks.client.createFileEntry.mockReset().mockResolvedValue({ success: true });
  mocks.client.renameFileEntry.mockReset().mockResolvedValue({ success: true });
  mocks.client.duplicateFileEntry.mockReset().mockResolvedValue({ success: true });
  mocks.client.deleteFileEntry.mockReset().mockResolvedValue({ success: true });
  mocks.sessionState.sessions.server1.fileExplorer = new Map();
  mocks.panelState.explorerShowHiddenFiles = false;
  mocks.panelState.toggleExplorerShowHiddenFiles.mockReset();
  mocks.panelState.setExpandedPathsForWorkspace.mockReset();
  mocks.revealExplorerDirectory.mockReset();
});

describe("useFileExplorerActions behavior", () => {
  test("uses workspace identity over the root and rejects blank scopes without leaking state", async () => {
    const secondWorkspace = workspaceRef("server1", "ws-2");
    const { result, rerender } = renderHook(
      ({
        activeWorkspace,
        workspaceRoot,
      }: {
        activeWorkspace: WorkspaceRef;
        workspaceRoot: string;
      }) => useFileExplorerActions({ workspace: activeWorkspace, workspaceRoot }),
      { initialProps: { activeWorkspace: workspace, workspaceRoot: "/repo" } },
    );

    await act(async () => {
      await result.current.requestDirectoryListing("src");
    });
    expect(mocks.client.listDirectory).toHaveBeenCalledWith("/repo", "src");
    expect(stateFor().has(workspace.key)).toBe(true);
    expect(stateFor().has(secondWorkspace.key)).toBe(false);

    rerender({ activeWorkspace: secondWorkspace, workspaceRoot: "   " });
    await act(async () => {
      expect(await result.current.requestDirectoryListing("src")).toBeNull();
    });
    expect(stateFor().has(workspace.key)).toBe(true);
    expect(stateFor().has(secondWorkspace.key)).toBe(true);
    expect(stateFor().get(secondWorkspace.key)).toMatchObject({
      isLoading: false,
      pendingRequest: null,
    });
    expect(mocks.client.listDirectory).toHaveBeenCalledTimes(1);
  });

  test("records successful directory loads and preserves history for background refreshes", async () => {
    const { result } = renderHook(() =>
      useFileExplorerActions({ workspace, workspaceRoot: "/repo" }),
    );

    await act(async () => {
      await result.current.requestDirectoryListing("src");
    });
    const key = workspace.key;
    const first = stateFor().get(key);
    expect(first).toMatchObject({
      isLoading: false,
      currentPath: "src",
      lastVisitedPath: "src",
      history: [".", "src"],
      lastError: null,
      pendingRequest: null,
    });
    expect(first?.directories.get("src")).toEqual(directory);
    expect(mocks.client.listDirectory).toHaveBeenCalledWith("/repo", "src");

    await act(async () => {
      await result.current.requestDirectoryListing("src", {
        recordHistory: false,
        setCurrentPath: false,
      });
    });
    const refreshed = stateFor().get(key);
    expect(refreshed).toMatchObject({ currentPath: "src", history: [".", "src"] });
    expect(refreshed?.directories.get("src")).toEqual(directory);
  });

  test("recovers listing failures and handles unavailable or disconnected workspaces", async () => {
    mocks.client.listDirectory.mockRejectedValueOnce(new Error("permission denied"));
    const { result, rerender } = renderHook(
      ({ workspaceRoot }) => useFileExplorerActions({ workspace, workspaceRoot }),
      { initialProps: { workspaceRoot: "/repo" } },
    );

    await act(async () => {
      await result.current.requestDirectoryListing("src");
    });
    expect(stateFor().get(workspace.key)).toMatchObject({
      isLoading: false,
      pendingRequest: null,
      lastError: "permission denied",
    });

    rerender({ workspaceRoot: "   " });
    await act(async () => {
      expect(await result.current.requestDirectoryListing("src")).toBeNull();
    });
    expect(stateFor().get(workspace.key)).toMatchObject({
      isLoading: false,
      pendingRequest: null,
      lastError: "Workspace is unavailable",
    });
  });

  test("forwards file mutations and refreshes the affected parent after successful mutations", async () => {
    const source = {
      fileName: "note.txt",
      mimeType: "text/plain",
      size: 4,
      readChunk: vi.fn(async () => new Uint8Array([1])),
      close: vi.fn(async () => undefined),
    };
    const { result } = renderHook(() =>
      useFileExplorerActions({ workspace, workspaceRoot: "/repo" }),
    );

    await act(async () => {
      await result.current.uploadFileEntry({
        parentPath: "src",
        fileName: "note.txt",
        mimeType: "text/plain",
        source,
        overwrite: true,
        uploadId: "upload-1",
        offset: 4,
      });
      await result.current.requestFileEntryUploadStatus({
        parentPath: "src",
        fileName: "note.txt",
        uploadId: "upload-1",
      });
      await result.current.createEntry({ parentPath: "src", name: "new.ts", kind: "file" });
      await result.current.renameEntry({ path: "src/note.txt", name: "renamed.txt" });
      await result.current.duplicateEntry("src/note.txt");
      await result.current.deleteEntry("src/note.txt");
      await result.current.revealDirectory("src/note.txt");
    });

    expect(mocks.client.uploadFileEntry).toHaveBeenCalledWith({
      cwd: "/repo",
      parentPath: "src",
      fileName: "note.txt",
      mimeType: "text/plain",
      source,
      overwrite: true,
      uploadId: "upload-1",
      offset: 4,
    });
    expect(mocks.client.requestFileEntryUploadStatus).toHaveBeenCalledWith({
      cwd: "/repo",
      parentPath: "src",
      fileName: "note.txt",
      uploadId: "upload-1",
    });
    expect(mocks.client.createFileEntry).toHaveBeenCalledWith({
      cwd: "/repo",
      parentPath: "src",
      name: "new.ts",
      kind: "file",
    });
    expect(mocks.client.renameFileEntry).toHaveBeenCalledWith({
      cwd: "/repo",
      path: "src/note.txt",
      name: "renamed.txt",
    });
    expect(mocks.client.duplicateFileEntry).toHaveBeenCalledWith({
      cwd: "/repo",
      path: "src/note.txt",
    });
    expect(mocks.client.deleteFileEntry).toHaveBeenCalledWith({
      cwd: "/repo",
      path: "src/note.txt",
    });
    expect(mocks.client.listDirectory).toHaveBeenCalledTimes(4);
    expect(mocks.revealExplorerDirectory).toHaveBeenCalledWith(
      expect.objectContaining({ directoryPath: "src/note.txt" }),
    );
  });
});
