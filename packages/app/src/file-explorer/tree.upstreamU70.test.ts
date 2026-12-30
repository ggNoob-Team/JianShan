import { describe, expect, test, vi } from "vitest";
import {
  DIRECTORY_LISTING_INVALIDATED,
  invalidateExplorerDirectoryListings,
  loadExplorerDirectory,
} from "./directory-listings";
import type { DirectoryListingResult } from "./directory-listings";
import {
  flattenExplorerTree,
  refreshExplorerDirectories,
  restoreExpandedDirectories,
} from "./tree";
import { filterVisibleExplorerEntries, isHiddenExplorerPath } from "./visibility";
import type {
  AgentFileExplorerState,
  ExplorerDirectory,
  ExplorerEntry,
} from "@/stores/session-store";

function entry(path: string, kind: "file" | "directory", name = path): ExplorerEntry {
  return { path, name, kind, size: 1, modifiedAt: "now" };
}

function state(): AgentFileExplorerState {
  return {
    listingGeneration: 0,
    directories: new Map(),
    isLoading: false,
    lastError: null,
    pendingRequest: null,
    currentPath: ".",
    history: ["."],
    lastVisitedPath: ".",
    selectedEntryPath: null,
  };
}

describe("file explorer public behavior after upstream merge", () => {
  test("filters hidden entries and flattens expanded directories in stable order", () => {
    const root: ExplorerDirectory = {
      path: ".",
      entries: [entry("z.ts", "file"), entry("src", "directory"), entry(".env", "file")],
    };
    const src: ExplorerDirectory = {
      path: "src",
      entries: [entry("src/index.ts", "file"), entry("src/.hidden", "file")],
    };
    const directories = new Map([
      [".", root],
      ["src", src],
    ]);

    expect(isHiddenExplorerPath("src/.hidden")).toBe(true);
    expect(filterVisibleExplorerEntries(root.entries, false).map(({ path }) => path)).toEqual([
      "z.ts",
      "src",
    ]);
    expect(
      flattenExplorerTree({
        directories,
        expandedPaths: new Set([".", "src"]),
        sortOption: "name",
        showHiddenFiles: false,
      }).map(({ entry: item, depth }) => [item.path, depth]),
    ).toEqual([
      ["src", 0],
      ["src/.hidden", 1],
      ["src/index.ts", 1],
      ["z.ts", 0],
    ]);
  });

  test("preserves the latest listing after invalidating an older in-flight response", async () => {
    let current = state();
    const updateState = (update: (value: AgentFileExplorerState) => AgentFileExplorerState) => {
      current = update(current);
      return current;
    };
    const deferredResult = new Promise<ExplorerDirectory>(() => undefined);
    const pending = loadExplorerDirectory({
      path: ".",
      updateState,
      listDirectory: () => deferredResult,
      fallbackError: "failed",
    });
    invalidateExplorerDirectoryListings(updateState, ["."]);
    expect(current.listingGeneration).toBe(1);
    expect(current.pendingRequest).toBeNull();
    expect(current.isLoading).toBe(false);
    void pending;
  });

  test("reports a listing error and refreshes only visible expanded paths", async () => {
    let current = state();
    const updateState = (update: (value: AgentFileExplorerState) => AgentFileExplorerState) => {
      current = update(current);
      return current;
    };
    await expect(
      loadExplorerDirectory({
        path: "src",
        updateState,
        listDirectory: async () => {
          throw new Error("permission denied");
        },
        fallbackError: "failed",
      }),
    ).resolves.toBeNull();
    expect(current).toMatchObject({
      isLoading: false,
      lastError: "permission denied",
      pendingRequest: null,
      currentPath: "src",
      history: [".", "src"],
    });

    const request = vi.fn(async () => null);
    const invalidate = vi.fn();
    await refreshExplorerDirectories({
      hasWorkspaceScope: true,
      expandedPaths: new Set([".", "src", ".git"]),
      showHiddenFiles: false,
      requestDirectoryListing: request,
      invalidateDirectoryListings: invalidate,
    });
    expect(invalidate).toHaveBeenCalledWith([".", "src"]);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenNthCalledWith(1, ".", {
      recordHistory: false,
      setCurrentPath: false,
    });
  });

  test("stops restoring expanded paths when a directory listing is invalidated", async () => {
    const root: ExplorerDirectory = {
      path: ".",
      entries: [entry("src", "directory")],
    };
    const request = vi.fn<(path: string) => Promise<DirectoryListingResult>>(
      async (_path: string): Promise<DirectoryListingResult> => DIRECTORY_LISTING_INVALIDATED,
    );
    await expect(
      restoreExpandedDirectories({
        rootDirectory: root,
        persistedExpandedPaths: new Set(["src"]),
        showHiddenFiles: false,
        requestDirectoryListing: request,
      }),
    ).resolves.toBe(DIRECTORY_LISTING_INVALIDATED);
    expect(request).toHaveBeenCalledWith("src");
  });
});
