import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { FileObserver, type FileObserverDependencies } from "./observer.js";
import type { FileVersion } from "@getpaseo/protocol/messages";

type CloseMock = ReturnType<typeof vi.fn<() => void>>;

interface WatchEntry {
  change: (filename: string | null) => void;
  error: () => void;
  close: CloseMock;
}

function dependencies(initial: FileVersion): {
  deps: FileObserverDependencies;
  watches: WatchEntry[];
  versions: FileVersion[];
} {
  const watches: WatchEntry[] = [];
  const versions = [initial];
  const deps: FileObserverDependencies = {
    watchDirectory: (_directory, onChange, onError) => {
      const close = vi.fn<() => void>();
      const entry: WatchEntry = { change: onChange, error: onError, close };
      watches.push(entry);
      return { close: entry.close };
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    getFileVersion: async () => versions.at(-1) ?? initial,
    readDirectoryIdentity: async () => ({ status: "present", id: "directory-1" }),
  };
  return { deps, watches, versions };
}

describe("FileObserver public lifecycle behavior", () => {
  const roots: string[] = [];
  beforeEach(() => vi.useFakeTimers());
  afterEach(async () => {
    vi.useRealTimers();
    await Promise.all(roots.splice(0).map((root) => removeTempDir(root)));
  });

  test("deduplicates shared subscriptions and only closes after the last release", async () => {
    const root = await createTempDir("file-observer-u70-");
    roots.push(root);
    const initial: FileVersion = {
      status: "ready",
      cwd: root,
      path: "notes.txt",
      size: 1,
      modifiedAt: "1",
      revision: "r1",
      kind: "text",
      mimeType: "text/plain",
    };
    const { deps, watches, versions } = dependencies(initial);
    const observer = new FileObserver(deps);
    const first = vi.fn();
    const second = vi.fn();
    const a = await observer.subscribe({ cwd: root, path: "notes.txt" }, first);
    const b = await observer.subscribe({ cwd: root, path: "notes.txt" }, second);
    expect(watches).toHaveLength(1);
    versions.push({ ...initial, size: 2, revision: "r2" });
    watches[0].change("notes.txt");
    await vi.advanceTimersByTimeAsync(50);
    expect(first).toHaveBeenCalledWith(expect.objectContaining({ revision: "r2" }));
    expect(second).toHaveBeenCalledWith(expect.objectContaining({ revision: "r2" }));
    a.unsubscribe();
    expect(watches[0]?.close).not.toHaveBeenCalled();
    b.unsubscribe();
    expect(watches[0]?.close).toHaveBeenCalledOnce();
  });

  test("enters fallback after watcher failure and disposes timers", async () => {
    const root = await createTempDir("file-observer-recovery-u70-");
    roots.push(root);
    const initial: FileVersion = {
      status: "ready",
      cwd: root,
      path: "notes.txt",
      size: 1,
      modifiedAt: "1",
      revision: "r1",
      kind: "text",
      mimeType: "text/plain",
    };
    const { deps, watches } = dependencies(initial);
    const observer = new FileObserver(deps);
    const listener = vi.fn();
    const subscription = await observer.subscribe({ cwd: root, path: "notes.txt" }, listener);
    watches[0].error();
    expect(watches[0].close).toHaveBeenCalledOnce();
    expect(watches).toHaveLength(1);
    subscription.unsubscribe();
    observer.dispose();
    expect(watches[0].close).toHaveBeenCalledOnce();
  });
});
