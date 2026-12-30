import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createFileObserver, type FileChange } from "../index.js";
import type { ObservationHost } from "./contracts.js";
import { createNativeRecursiveBackend } from "./native-recursive.js";
import { createObserverPaths } from "./paths.js";

interface WatchHarness {
  observe(
    root: string,
    listener: (eventType: string, filename: string | null) => void,
  ): {
    close(): void;
    on(event: "error", listener: (error: Error) => void): unknown;
  };
  emit(eventType: string, filename: string | null): void;
  emitError(error: Error): void;
  closeCount(): number;
}

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeTempDir(root)));
});

async function createRoot(): Promise<string> {
  const root = await createTempDir("paseo-native-recursive-lane-u70-");
  roots.push(root);
  return root;
}

function createWatchHarness(): WatchHarness {
  let listener: ((eventType: string, filename: string | null) => void) | null = null;
  let errorListener: ((error: Error) => void) | null = null;
  let closes = 0;
  return {
    observe(_root, nextListener) {
      listener = nextListener;
      return {
        close() {
          closes += 1;
        },
        on(_event, nextErrorListener) {
          errorListener = nextErrorListener;
        },
      };
    },
    emit(eventType, filename) {
      listener?.(eventType, filename);
    },
    emitError(error) {
      errorListener?.(error);
    },
    closeCount() {
      return closes;
    },
  };
}

function createHost(
  root: string,
  events: FileChange[],
  active: { value: boolean },
  errors: Error[],
): ObservationHost {
  const metrics = createFileObserver().getDiagnostics();
  const paths = createObserverPaths(process.platform);
  return {
    root,
    precision: "changes",
    metrics,
    isActive: () => active.value,
    isIgnored: () => false,
    isIgnoredRoot: () => false,
    isPathInside: paths.isInside,
    queueEvent: (type, eventPath) => events.push({ type, path: eventPath }),
    fail: (error) => {
      errors.push(error);
      active.value = false;
    },
  };
}

describe("native recursive observer backend behavior", () => {
  test("loads an inventory, publishes an update, and closes its watcher once", async () => {
    const root = await createRoot();
    const filePath = path.join(root, "tracked.txt");
    await writeFile(filePath, "before", "utf8");
    const events: FileChange[] = [];
    const active = { value: true };
    const errors: Error[] = [];
    const watch = createWatchHarness();
    const paths = createObserverPaths(process.platform);
    const backend = createNativeRecursiveBackend(
      createHost(root, events, active, errors),
      paths,
      watch.observe,
    );

    await backend.start();
    expect(backend.getDiagnostics()).toMatchObject({
      nativeHandleCount: 1,
      nativeTrackedFileCount: 1,
      pendingClassificationCount: 0,
    });

    watch.emit("change", filePath);
    expect(events).toEqual([{ type: "update", path: filePath }]);

    const firstClose = backend.close();
    const secondClose = backend.close();
    expect(firstClose).toBe(secondClose);
    await firstClose;
    expect(watch.closeCount()).toBe(1);
    expect(backend.getDiagnostics()).toEqual({
      nativeHandleCount: 0,
      nativeTrackedFileCount: 0,
      pendingReconciliationWorkCount: 0,
      pendingClassificationCount: 0,
      reconciliationInFlight: false,
    });
  });

  test("reports a deleted tracked file from a rename notification without waiting for a real watcher", async () => {
    const root = await createRoot();
    const filePath = path.join(root, "removed.txt");
    await writeFile(filePath, "before", "utf8");
    const events: FileChange[] = [];
    const active = { value: true };
    const errors: Error[] = [];
    const watch = createWatchHarness();
    const paths = createObserverPaths(process.platform);
    const backend = createNativeRecursiveBackend(
      createHost(root, events, active, errors),
      paths,
      watch.observe,
    );

    await backend.start();
    await removeTempDir(filePath);
    watch.emit("rename", filePath);
    await backend.close();

    expect(events).toEqual([{ type: "delete", path: filePath }]);
    expect(errors).toEqual([]);
  });

  test("reconciles an ignore update by deleting ignored inventory entries", async () => {
    const root = await createRoot();
    const generated = path.join(root, "generated");
    const tracked = path.join(root, "tracked.txt");
    await mkdir(generated);
    await writeFile(path.join(generated, "bundle.js"), "generated", "utf8");
    await writeFile(tracked, "tracked", "utf8");
    const events: FileChange[] = [];
    const active = { value: true };
    const errors: Error[] = [];
    const watch = createWatchHarness();
    const paths = createObserverPaths(process.platform);
    let ignored = false;
    const host = createHost(root, events, active, errors);
    host.isIgnored = (eventPath) => ignored && paths.isInside(generated, eventPath);
    const backend = createNativeRecursiveBackend(host, paths, watch.observe);

    await backend.start();
    expect(backend.getDiagnostics().nativeTrackedFileCount).toBe(2);
    ignored = true;
    await backend.updateIgnore();

    expect(backend.getDiagnostics().nativeTrackedFileCount).toBe(1);
    expect(events).toEqual([
      { type: "delete", path: path.join(generated, "bundle.js") },
      { type: "delete", path: generated },
    ]);

    watch.emit("change", path.join(generated, "bundle.js"));
    expect(events).toEqual([
      { type: "delete", path: path.join(generated, "bundle.js") },
      { type: "delete", path: generated },
    ]);
    expect(errors).toEqual([]);
  });

  test("surfaces watcher failures and ignores events after the host becomes inactive", async () => {
    const root = await createRoot();
    const events: FileChange[] = [];
    const active = { value: true };
    const errors: Error[] = [];
    const watch = createWatchHarness();
    const paths = createObserverPaths(process.platform);
    const backend = createNativeRecursiveBackend(
      createHost(root, events, active, errors),
      paths,
      watch.observe,
    );

    await backend.start();
    const failure = new Error("watcher failed");
    watch.emitError(failure);
    watch.emit("change", null);

    expect(errors).toEqual([failure]);
    expect(events).toEqual([]);
    await backend.close();
  });
});
