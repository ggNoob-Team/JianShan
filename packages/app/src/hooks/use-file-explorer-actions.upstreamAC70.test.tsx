/** @vitest-environment jsdom */

import {
  DaemonClient,
  type FileExplorerDirectoryPayload,
} from "@getpaseo/client/internal/daemon-client";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { DIRECTORY_LISTING_INVALIDATED } from "@/file-explorer/directory-listings";
import { useSessionStore } from "@/stores/session-store";
import { workspaceRef, type WorkspaceRef } from "@/workspace/ref";
import { useFileExplorerActions } from "./use-file-explorer-actions";

const hostA = "wave177-host-a";
const hostB = "wave177-host-b";
const workspaceA = workspaceRef(hostA, "shared-workspace");
const workspaceB = workspaceRef(hostB, "shared-workspace");

type OfflineDirectoryResponse =
  | FileExplorerDirectoryPayload
  | Promise<FileExplorerDirectoryPayload>
  | Error;

class OfflineExplorerClient extends DaemonClient {
  readonly calls: Array<{ cwd: string; path: string }> = [];
  private responseIndex = 0;

  constructor(private readonly responses: readonly OfflineDirectoryResponse[]) {
    super({ url: "ws://offline-file-explorer.test", clientId: "wave177-file-explorer" });
  }

  override async listDirectory(cwd: string, path: string): Promise<FileExplorerDirectoryPayload> {
    this.calls.push({ cwd, path });
    const response = this.responses[this.responseIndex];
    this.responseIndex += 1;
    if (response instanceof Error) {
      throw response;
    }
    if (!response) {
      throw new Error("No offline directory response configured");
    }
    return await response;
  }
}

function directory(path: string, fileName: string): FileExplorerDirectoryPayload {
  return {
    path,
    entries: [
      {
        name: fileName,
        path: `${path}/${fileName}`,
        kind: "file",
        size: 12,
        modifiedAt: "2026-12-29T00:00:00.000Z",
      },
    ],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function explorerState(workspace: WorkspaceRef) {
  return useSessionStore.getState().sessions[workspace.serverId]?.fileExplorer.get(workspace.key);
}

beforeEach(() => {
  useSessionStore.getState().clearSession(hostA);
  useSessionStore.getState().clearSession(hostB);
});

afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession(hostA);
  useSessionStore.getState().clearSession(hostB);
});

describe("useFileExplorerActions upstream workspace scope behavior", () => {
  test("routes same workspace ids by host identity and denies blank scopes without changing the prior workspace", async () => {
    const clientA = new OfflineExplorerClient([directory("src", "a.ts")]);
    const clientB = new OfflineExplorerClient([directory("src", "b.ts")]);
    useSessionStore.getState().initializeSession(hostA, clientA);
    useSessionStore.getState().initializeSession(hostB, clientB);

    const { result, rerender } = renderHook(
      ({ workspace, workspaceRoot }: { workspace: WorkspaceRef; workspaceRoot: string | null }) =>
        useFileExplorerActions({ workspace, workspaceRoot }),
      { initialProps: { workspace: workspaceA, workspaceRoot: "/repo-a" } },
    );

    await act(async () => {
      await result.current.requestDirectoryListing("src");
    });

    rerender({ workspace: workspaceB, workspaceRoot: "/repo-b" });
    await act(async () => {
      await result.current.requestDirectoryListing("src");
    });

    expect(clientA.calls).toEqual([{ cwd: "/repo-a", path: "src" }]);
    expect(clientB.calls).toEqual([{ cwd: "/repo-b", path: "src" }]);
    expect(explorerState(workspaceA)?.directories.get("src")).toEqual(directory("src", "a.ts"));
    expect(explorerState(workspaceB)?.directories.get("src")).toEqual(directory("src", "b.ts"));

    rerender({ workspace: workspaceB, workspaceRoot: "  " });
    await act(async () => {
      await expect(
        result.current.uploadFileEntry({
          parentPath: "src",
          fileName: "blocked.ts",
          mimeType: "text/plain",
          source: {
            fileName: "blocked.ts",
            mimeType: "text/plain",
            size: 1,
            readChunk: async () => new Uint8Array([1]),
            close: async () => undefined,
          },
        }),
      ).rejects.toThrow("Workspace is unavailable");
      expect(await result.current.requestDirectoryListing("src")).toBeNull();
    });

    expect(clientB.calls).toEqual([{ cwd: "/repo-b", path: "src" }]);
    expect(explorerState(workspaceA)?.directories.get("src")).toEqual(directory("src", "a.ts"));
    expect(explorerState(workspaceB)?.directories.get("src")).toEqual(directory("src", "b.ts"));
  });

  test("clears an in-flight listing, rejects its stale reply, and recovers on a fresh retry", async () => {
    const first = deferred<FileExplorerDirectoryPayload>();
    const client = new OfflineExplorerClient([first.promise, directory("src", "fresh.ts")]);
    useSessionStore.getState().initializeSession(hostA, client);

    const { result } = renderHook(() =>
      useFileExplorerActions({ workspace: workspaceA, workspaceRoot: "/repo" }),
    );

    let staleResult: Awaited<ReturnType<typeof result.current.requestDirectoryListing>> | undefined;
    let firstRequest: Promise<Awaited<ReturnType<typeof result.current.requestDirectoryListing>>> =
      Promise.resolve(null);
    firstRequest = result.current.requestDirectoryListing("src");
    await waitFor(() => {
      expect(explorerState(workspaceA)).toMatchObject({
        isLoading: true,
        pendingRequest: { path: "src", mode: "list" },
      });
    });

    await act(async () => {
      result.current.invalidateDirectoryListings(["."]);
      expect(explorerState(workspaceA)).toMatchObject({
        listingGeneration: 1,
        isLoading: false,
        pendingRequest: null,
        lastError: null,
      });
      first.resolve(directory("src", "stale.ts"));
      staleResult = await firstRequest!;
    });

    expect(staleResult).toBe(DIRECTORY_LISTING_INVALIDATED);
    expect(explorerState(workspaceA)?.directories.has("src")).toBe(false);
    expect(client.calls).toEqual([{ cwd: "/repo", path: "src" }]);

    await act(async () => {
      await result.current.requestDirectoryListing("src");
    });

    await waitFor(() => {
      expect(explorerState(workspaceA)).toMatchObject({
        isLoading: false,
        pendingRequest: null,
        lastError: null,
      });
    });
    expect(explorerState(workspaceA)?.directories.get("src")).toEqual(directory("src", "fresh.ts"));
    expect(client.calls).toEqual([
      { cwd: "/repo", path: "src" },
      { cwd: "/repo", path: "src" },
    ]);
  });
});
