import { EventEmitter } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import { createFileObserver, type FileChange } from "../index.js";
import { createNativeRecursiveBackend } from "./native-recursive.js";
import type { DirectoryWatcher } from "../../../utils/watch-directory.js";
import { createObserverPaths } from "./paths.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeTempDir(root)));
});

function watcherHarness() {
  const emitter = new EventEmitter();
  const watched: string[] = [];
  const closed: string[] = [];
  const observe = (
    root: string,
    listener: (event: string, filename: string | null) => void,
  ): DirectoryWatcher => {
    watched.push(root);
    emitter.on(root, listener);
    return {
      close: () => {
        closed.push(root);
        emitter.removeListener(root, listener);
      },
      on: (event, onError) => emitter.on(`${root}:${event}`, onError),
    };
  };
  return {
    watched,
    closed,
    observe,
    emit: (root: string, event: string, filename: string | null) =>
      emitter.emit(root, event, filename),
    error: (root: string, error: Error) => emitter.emit(`${root}:error`, error),
  };
}

function hostFor(
  root: string,
  events: FileChange[],
  active: { value: boolean },
  ignored: () => boolean,
  failures: Error[],
) {
  const paths = createObserverPaths(process.platform);
  return {
    root,
    precision: "exact" as const,
    metrics: createFileObserver().getDiagnostics(),
    isActive: () => active.value,
    isIgnored: (path: string) => ignored() && paths.isInside(join(root, "generated"), path),
    isIgnoredRoot: (path: string) => ignored() && path === join(root, "generated"),
    isPathInside: paths.isInside,
    queueEvent: (type: FileChange["type"], path: string) => events.push({ type, path }),
    fail: (error: Error) => {
      failures.push(error);
      active.value = false;
    },
  };
}

describe("native recursive observer upstream behavior", () => {
  test("reconciles a real nested file change and closes every watcher exactly once", async () => {
    const root = await createTempDir("native-recursive-upstream-u70-");
    roots.push(root);
    const nested = join(root, "nested");
    await mkdir(nested);
    const tracked = join(nested, "tracked.txt");
    await writeFile(tracked, "before");
    const harness = watcherHarness();
    const events: FileChange[] = [];
    const active = { value: true };
    const failures: Error[] = [];
    const paths = createObserverPaths(process.platform);
    const backend = createNativeRecursiveBackend(
      hostFor(root, events, active, () => false, failures),
      paths,
      harness.observe,
    );

    await backend.start();
    harness.emit(root, "change", tracked);
    expect(events).toEqual([{ type: "update", path: tracked }]);
    expect(harness.watched).toContain(root);
    active.value = false;
    await backend.close();
    await backend.close();
    expect(harness.closed).toEqual([root]);
    expect(failures).toEqual([]);
  });

  test("ignores an excluded subtree during event admission and reports watcher failure", async () => {
    const root = await createTempDir("native-recursive-ignore-u70-");
    roots.push(root);
    await mkdir(join(root, "generated"));
    await writeFile(join(root, "generated", "bundle.js"), "bundle");
    const harness = watcherHarness();
    const events: FileChange[] = [];
    const active = { value: true };
    const failures: Error[] = [];
    const paths = createObserverPaths(process.platform);
    let ignored = false;
    const backend = createNativeRecursiveBackend(
      hostFor(root, events, active, () => ignored, failures),
      paths,
      harness.observe,
    );

    await backend.start();
    ignored = true;
    await backend.updateIgnore();
    expect(events).toEqual([
      { type: "delete", path: join(root, "generated", "bundle.js") },
      { type: "delete", path: join(root, "generated") },
    ]);
    harness.emit(root, "rename", join(root, "generated", "new.js"));
    expect(events).toEqual([
      { type: "delete", path: join(root, "generated", "bundle.js") },
      { type: "delete", path: join(root, "generated") },
    ]);
    const failure = new Error("watcher offline");
    harness.error(root, failure);
    expect(failures).toEqual([failure]);
    expect(active.value).toBe(false);
    await backend.close();
  });
});
