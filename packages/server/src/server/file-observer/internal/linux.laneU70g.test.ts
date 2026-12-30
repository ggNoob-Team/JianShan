import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import { EventEmitter } from "node:events";
import type { FSWatcher } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createFileObserver } from "../index.js";
import { createLinuxBackend } from "./linux.js";
import type { FileChange } from "../index.js";
import { createObserverPaths } from "./paths.js";

const roots: string[] = [];

class FakeWatcher extends EventEmitter implements FSWatcher {
  constructor(private readonly closeWatcher: () => void) {
    super();
  }

  close(): void {
    this.closeWatcher();
  }

  ref(): this {
    return this;
  }

  unref(): this {
    return this;
  }
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map((root) => removeTempDir(root)));
});

function createWatchHarness() {
  const events = new EventEmitter();
  const watched: string[] = [];
  const closed: string[] = [];
  return {
    watched,
    closed,
    observe(directory: string, listener: (eventType: string, filename: string | null) => void) {
      watched.push(directory);
      events.on(directory, listener);
      return new FakeWatcher(() => {
        closed.push(directory);
        events.removeListener(directory, listener);
      });
    },
    emit(directory: string, eventType: string, filename: string | null) {
      events.emit(directory, eventType, filename);
    },
  };
}

describe("Linux file observer backend lane U70g", () => {
  test("discovers nested directories, emits creates and deletes, and closes every watcher", async () => {
    const root = await createTempDir("paseo-linux-observer-u70g-");
    roots.push(root);
    const nested = join(root, "nested");
    await mkdir(nested);
    const existing = join(nested, "existing.txt");
    await writeFile(existing, "before");
    const watch = createWatchHarness();
    const paths = createObserverPaths(process.platform);
    const observer = createFileObserver();
    const events: FileChange[] = [];
    let active = true;
    const backend = createLinuxBackend(
      {
        root,
        precision: "changes",
        metrics: observer.getDiagnostics(),
        isActive: () => active,
        isIgnored: () => false,
        isIgnoredRoot: () => false,
        isPathInside: paths.isInside,
        queueEvent: (type, filePath) => events.push({ type, path: filePath }),
        fail: () => {
          throw new Error("unexpected observer failure");
        },
      },
      paths,
      watch.observe,
    );

    await backend.start();
    events.length = 0;
    const created = join(nested, "created.txt");
    await writeFile(created, "created");
    watch.emit(nested, "rename", "created.txt");
    await vi.advanceTimersByTimeAsync(50);
    expect(events).toContainEqual({ type: "create", path: created });

    await removeTempDir(created);
    watch.emit(nested, "rename", "created.txt");
    await vi.advanceTimersByTimeAsync(50);
    expect(events).toContainEqual({ type: "delete", path: created });
    expect(watch.watched).toContain(root);
    expect(watch.watched).toContain(nested);

    active = false;
    await backend.close();
    expect(new Set(watch.closed)).toEqual(new Set(watch.watched));
    expect(backend.getDiagnostics()).toEqual({
      nativeHandleCount: 0,
      nativeTrackedFileCount: 0,
      pendingReconciliationWorkCount: 0,
      pendingClassificationCount: 0,
      reconciliationInFlight: false,
    });
    await observer.close();
  });

  test("removes ignored subtree watchers and rescans after ignore changes", async () => {
    const root = await createTempDir("paseo-linux-ignore-u70g-");
    roots.push(root);
    const ignored = join(root, "generated");
    await mkdir(ignored);
    await writeFile(join(ignored, "bundle.js"), "generated");
    const watch = createWatchHarness();
    const paths = createObserverPaths(process.platform);
    const observer = createFileObserver();
    const events: FileChange[] = [];
    let active = true;
    let ignoredNow = false;
    const backend = createLinuxBackend(
      {
        root,
        precision: "changes",
        metrics: observer.getDiagnostics(),
        isActive: () => active,
        isIgnored: (filePath) => ignoredNow && paths.isInside(ignored, filePath),
        isIgnoredRoot: (filePath) => ignoredNow && paths.isInside(ignored, filePath),
        isPathInside: paths.isInside,
        queueEvent: (type, filePath) => events.push({ type, path: filePath }),
        fail: (error) => {
          throw error;
        },
      },
      paths,
      watch.observe,
    );

    await backend.start();
    expect(watch.watched).toContain(ignored);
    ignoredNow = true;
    await backend.updateIgnore();
    expect(watch.closed).toContain(ignored);
    expect(backend.getDiagnostics().nativeHandleCount).toBe(1);
    events.length = 0;
    watch.emit(ignored, "rename", "new.js");
    await vi.advanceTimersByTimeAsync(50);
    expect(events).toEqual([]);

    active = false;
    await backend.close();
    await observer.close();
  });
});
