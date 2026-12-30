/** @vitest-environment jsdom */

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import {
  createAgentArchiveReconciler,
  type AgentArchiveDirectoryPort,
  type AgentArchiveReconciler,
} from "@/runtime/agent-archive-reconciler";
import { useArchiveAgent } from "./use-archive-agent";

const SERVER_ID = "server-a";
const AGENT_ID = "agent-1";
const ARCHIVE_INPUT = { serverId: SERVER_ID, agentId: AGENT_ID };

interface ArchiveResult {
  archivedAt: string;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

class ArchiveReconcilerClient extends DaemonClient {
  readonly calls: string[] = [];

  constructor(private readonly archive: (agentId: string) => Promise<ArchiveResult>) {
    super({
      url: "ws://archive-reconciler.invalid",
      clientId: "archive-reconciler-client",
      reconnect: { enabled: false },
    });
  }

  override archiveAgent(agentId: string): Promise<ArchiveResult> {
    this.calls.push(agentId);
    return this.archive(agentId);
  }
}

interface ArchiveRuntimeHarness {
  client: ArchiveReconcilerClient;
  directoryState: "active" | "archived";
  overlay: Parameters<AgentArchiveDirectoryPort["setAgentArchiveOverlay"]>[1];
  reconciler: AgentArchiveReconciler;
}

const runtimeHarness: { current: ArchiveRuntimeHarness | null } = { current: null };

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => {
    const harness = runtimeHarness.current;
    if (!harness) throw new Error("archive runtime harness is not initialized");
    return {
      getPendingArchiveAgentKeys: () => harness.reconciler.getPendingArchiveKeys(),
      subscribeAgentArchive: (listener: () => void) => harness.reconciler.subscribe(listener),
      setAgentArchiveDesired: (
        serverId: string,
        agentId: string,
        desired: "active" | "archived",
        options?: Parameters<AgentArchiveReconciler["setDesired"]>[3],
      ) => harness.reconciler.setDesired(serverId, agentId, desired, options),
      whenAgentArchiveSettled: (serverId: string, agentId: string) =>
        harness.reconciler.whenSettled(serverId, agentId),
    };
  },
}));

function createArchiveHarness(
  archive: (agentId: string) => Promise<ArchiveResult>,
): ArchiveRuntimeHarness {
  const client = new ArchiveReconcilerClient(archive);
  let reconciler: AgentArchiveReconciler;
  const harness: ArchiveRuntimeHarness = {
    client,
    directoryState: "active",
    overlay: null,
    get reconciler() {
      return reconciler;
    },
  };
  reconciler = createAgentArchiveReconciler({
    getDirectory: () => ({
      getObservedAgent: () => undefined,
      getObservedArchiveState: () => harness.directoryState,
      setAgentArchiveOverlay: (_agentId, overlay) => {
        harness.overlay = overlay;
      },
      commitObservedAgentArchived: (agentId, archivedAt) => {
        expect(archivedAt).toMatch(/^2026-04-01T/);
        harness.directoryState = "archived";
        reconciler.onObservedAgentsChanged(SERVER_ID, [agentId]);
      },
      commitObservedAgentActive: () => {
        harness.directoryState = "active";
      },
    }),
    getClient: () => client,
    isConnected: () => true,
    getServerInfo: () => ({ features: { unarchiveAgent: false } }),
    refreshDirectory: async () => undefined,
  });
  return harness;
}

describe("useArchiveAgent with the host-runtime archive reconciler", () => {
  beforeEach(() => {
    runtimeHarness.current = createArchiveHarness(async () => ({
      archivedAt: "2026-04-01T03:00:00.000Z",
    }));
  });

  afterEach(() => {
    runtimeHarness.current?.reconciler.dispose();
    runtimeHarness.current = null;
  });

  it("projects archive immediately and commits the observed archived state", async () => {
    const response = deferred<ArchiveResult>();
    const harness = createArchiveHarness(() => response.promise);
    runtimeHarness.current?.reconciler.dispose();
    runtimeHarness.current = harness;
    const { result } = renderHook(() => useArchiveAgent());

    let archivePromise!: Promise<void>;
    act(() => {
      archivePromise = result.current.archiveAgent(ARCHIVE_INPUT);
    });

    await waitFor(() => expect(result.current.isArchivingAgent(ARCHIVE_INPUT)).toBe(true));
    expect(harness.overlay?.desired).toBe("archived");
    expect(harness.directoryState).toBe("active");
    expect(harness.client.calls).toEqual([AGENT_ID]);

    response.resolve({ archivedAt: "2026-04-01T04:00:00.000Z" });
    await act(async () => {
      await archivePromise;
    });

    expect(harness.directoryState).toBe("archived");
    expect(harness.overlay).toBeNull();
    expect(result.current.isArchivingAgent(ARCHIVE_INPUT)).toBe(false);
  });

  it("coalesces concurrent duplicate archive requests into one pending reconciler operation", async () => {
    const response = deferred<ArchiveResult>();
    const harness = createArchiveHarness(() => response.promise);
    runtimeHarness.current?.reconciler.dispose();
    runtimeHarness.current = harness;
    const { result } = renderHook(() => useArchiveAgent());

    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = result.current.archiveAgent(ARCHIVE_INPUT);
      second = result.current.archiveAgent(ARCHIVE_INPUT);
    });

    await waitFor(() => expect(result.current.isArchivingAgent(ARCHIVE_INPUT)).toBe(true));
    expect(harness.client.calls).toEqual([AGENT_ID]);
    expect(harness.overlay?.desired).toBe("archived");

    response.resolve({ archivedAt: "2026-04-01T04:30:00.000Z" });
    await act(async () => {
      await Promise.all([first, second]);
    });

    expect(harness.directoryState).toBe("archived");
    expect(harness.overlay).toBeNull();
    expect(result.current.isArchivingAgent(ARCHIVE_INPUT)).toBe(false);
  });

  it("rolls back a failed archive and recovers on a subsequent retry", async () => {
    const failed = deferred<ArchiveResult>();
    const recovered = deferred<ArchiveResult>();
    let attempt = 0;
    const harness = createArchiveHarness(() => {
      attempt += 1;
      return attempt === 1 ? failed.promise : recovered.promise;
    });
    runtimeHarness.current?.reconciler.dispose();
    runtimeHarness.current = harness;
    const { result } = renderHook(() => useArchiveAgent());

    let failedArchive!: Promise<void>;
    act(() => {
      failedArchive = result.current.archiveAgent(ARCHIVE_INPUT);
    });
    await waitFor(() => expect(harness.overlay?.desired).toBe("archived"));
    failed.reject(new Error("archive transport failed"));

    await act(async () => {
      await expect(failedArchive).rejects.toThrow("archive transport failed");
    });
    await waitFor(() => expect(result.current.isArchivingAgent(ARCHIVE_INPUT)).toBe(false));
    expect(harness.overlay).toBeNull();
    expect(harness.directoryState).toBe("active");

    let retryArchive!: Promise<void>;
    act(() => {
      retryArchive = result.current.archiveAgent(ARCHIVE_INPUT);
    });
    await waitFor(() => expect(result.current.isArchivingAgent(ARCHIVE_INPUT)).toBe(true));
    expect(harness.client.calls).toEqual([AGENT_ID, AGENT_ID]);

    recovered.resolve({ archivedAt: "2026-04-01T05:00:00.000Z" });
    await act(async () => {
      await retryArchive;
    });

    expect(harness.directoryState).toBe("archived");
    expect(harness.overlay).toBeNull();
    expect(result.current.isArchivingAgent(ARCHIVE_INPUT)).toBe(false);
  });

  it("settles a late archive result after the hook unmounts and releases the overlay", async () => {
    const response = deferred<ArchiveResult>();
    const harness = createArchiveHarness(() => response.promise);
    runtimeHarness.current?.reconciler.dispose();
    runtimeHarness.current = harness;
    const { result, unmount } = renderHook(() => useArchiveAgent());

    let archivePromise!: Promise<void>;
    act(() => {
      archivePromise = result.current.archiveAgent(ARCHIVE_INPUT);
    });
    await waitFor(() => expect(result.current.isArchivingAgent(ARCHIVE_INPUT)).toBe(true));
    unmount();

    response.resolve({ archivedAt: "2026-04-01T06:00:00.000Z" });
    await archivePromise;

    expect(harness.directoryState).toBe("archived");
    expect(harness.overlay).toBeNull();
    expect(harness.reconciler.getPendingArchiveKeys()).toEqual(new Set());
  });
});
