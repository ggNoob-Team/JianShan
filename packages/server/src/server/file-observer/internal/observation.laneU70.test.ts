import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type {
  BackendDiagnostics,
  ObservationBackend,
  ObservationHost,
  ObserverMetrics,
} from "./contracts.js";
import { createManagedObservation } from "./observation.js";
import { createObserverPaths } from "./paths.js";
import type { FileChange, FileObserverCallback, FileObserverOptions } from "../index.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeTempDir(root)));
});

async function createRoot(): Promise<string> {
  const root = await createTempDir("paseo-observation-lane-u70-");
  roots.push(root);
  await writeFile(path.join(root, "tracked.txt"), "tracked", "utf8");
  return root;
}

function createMetrics(): ObserverMetrics {
  return {
    reconciliationCount: 0,
    scopedReconciliationCount: 0,
    fullReconciliationCount: 0,
    reconciliationFailureCount: 0,
    observerFailureCount: 0,
    directoryLimitFailureCount: 0,
    nativeEventCount: 0,
    nativeChangeEventCount: 0,
    nativeRenameEventCount: 0,
    nativePathlessEventCount: 0,
    nativeClassificationCount: 0,
    nativeShallowScanCount: 0,
    lastReconciliationDurationMs: 0,
    maxReconciliationDurationMs: 0,
  };
}

function emptyDiagnostics(): BackendDiagnostics {
  return {
    nativeHandleCount: 0,
    nativeTrackedFileCount: 0,
    pendingReconciliationWorkCount: 0,
    pendingClassificationCount: 0,
    reconciliationInFlight: false,
  };
}

interface BackendControls {
  backend: ObservationBackend;
  host(): ObservationHost;
  closeCalls(): number;
  updateIgnoreCalls(): number;
  rejectUpdate(error: Error): void;
  setHost(host: ObservationHost): void;
}

function createBackendControls(): BackendControls {
  let observationHost: ObservationHost | undefined;
  let closeCount = 0;
  let updateIgnoreCount = 0;
  let updateError: Error | undefined;
  const backend: ObservationBackend = {
    async start() {
      return;
    },
    async updateIgnore() {
      updateIgnoreCount += 1;
      if (updateError) throw updateError;
    },
    async close() {
      closeCount += 1;
    },
    getDiagnostics: emptyDiagnostics,
  };
  return {
    backend,
    host() {
      if (!observationHost) throw new Error("observation host was not created");
      return observationHost;
    },
    closeCalls() {
      return closeCount;
    },
    updateIgnoreCalls() {
      return updateIgnoreCount;
    },
    rejectUpdate(error) {
      updateError = error;
    },
    setHost(host) {
      observationHost = host;
    },
  };
}

function createObservation(
  root: string,
  controls: BackendControls,
  callback: FileObserverCallback,
): ReturnType<typeof createManagedObservation> {
  const paths = createObserverPaths(process.platform);
  return createManagedObservation({
    root,
    callback,
    options: {} satisfies FileObserverOptions,
    paths,
    metrics: createMetrics(),
    createBackend: (host) => {
      controls.setHost(host);
      return controls.backend;
    },
    onClosed: () => undefined,
  });
}

describe("managed file observation behavior", () => {
  test("unsubscribe is an awaited barrier that cancels queued delivery and is idempotent", async () => {
    const root = await createRoot();
    const controls = createBackendControls();
    const callbacks: Array<{ error: Error | null; events: FileChange[] }> = [];
    const observation = createObservation(root, controls, (error, events) => {
      callbacks.push({ error, events });
    });
    await observation.start();

    const host = controls.host();
    host.queueEvent("update", path.join(root, "tracked.txt"));
    const firstClose = observation.close();
    const secondClose = observation.close();
    expect(firstClose).toBe(secondClose);
    await firstClose;

    expect(callbacks).toEqual([]);
    expect(controls.closeCalls()).toBe(1);
    expect(observation.getDiagnostics().pendingEventCount).toBe(0);
    host.queueEvent("update", path.join(root, "tracked.txt"));
    expect(callbacks).toEqual([]);
  });

  test("ignore updates remove already queued ignored paths before the backend barrier resolves", async () => {
    const root = await createRoot();
    const generated = path.join(root, "generated");
    const controls = createBackendControls();
    const callbacks: Array<FileChange[]> = [];
    const observation = createObservation(root, controls, (_error, events) => {
      callbacks.push(events);
    });
    await observation.start();

    const host = controls.host();
    host.queueEvent("create", path.join(generated, "bundle.js"));
    host.queueEvent("create", path.join(root, "tracked.txt"));
    await observation.subscription().updateIgnore([generated]);
    expect(controls.updateIgnoreCalls()).toBe(1);
    expect(observation.getDiagnostics().pendingEventCount).toBe(1);

    await observation.close();
    expect(callbacks).toEqual([]);
  });

  test("backend ignore failures notify the subscriber and clean up the failed observation", async () => {
    const root = await createRoot();
    const controls = createBackendControls();
    const callbacks: Array<{ error: Error | null; events: FileChange[] }> = [];
    const observation = createObservation(root, controls, (error, events) => {
      callbacks.push({ error, events });
    });
    await observation.start();
    const failure = new Error("ignore refresh failed");
    controls.rejectUpdate(failure);

    await expect(
      observation.subscription().updateIgnore([path.join(root, "generated")]),
    ).rejects.toBe(failure);

    expect(callbacks).toEqual([{ error: failure, events: [] }]);
    expect(controls.closeCalls()).toBe(1);
    expect(observation.getDiagnostics().pendingEventCount).toBe(0);
  });

  test("a backend start failure closes the backend before returning the original error", async () => {
    const root = await createRoot();
    const controls = createBackendControls();
    const startFailure = new Error("initial scan failed");
    controls.backend.start = async () => {
      throw startFailure;
    };
    const observation = createObservation(root, controls, () => undefined);

    await expect(observation.start()).rejects.toBe(startFailure);
    expect(controls.closeCalls()).toBe(1);
  });
});
