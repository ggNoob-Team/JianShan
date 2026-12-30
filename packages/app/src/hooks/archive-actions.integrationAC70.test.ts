/** @vitest-environment jsdom */

import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import {
  createAgentArchiveReconciler,
  type AgentArchiveDirectoryPort,
  type AgentArchiveReconciler,
} from "@/runtime/agent-archive-reconciler";
import { archiveAgent } from "./use-archive-agent";

const SERVER_ID = "archive-actions-host";
const PRIMARY_AGENT_ID = "agent-primary";
const SECONDARY_AGENT_ID = "agent-secondary";

type ArchiveState = "active" | "archived";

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

class ArchiveActionsClient extends DaemonClient {
  readonly calls: string[] = [];
  private readonly responses = new Map<string, () => Promise<ArchiveResult>>();

  constructor() {
    super({
      url: "ws://archive-actions.invalid",
      clientId: "archive-actions-client",
      reconnect: { enabled: false },
    });
  }

  setResponse(agentId: string, response: () => Promise<ArchiveResult>): void {
    this.responses.set(agentId, response);
  }

  override archiveAgent(agentId: string): Promise<ArchiveResult> {
    this.calls.push(agentId);
    const response = this.responses.get(agentId);
    if (!response) {
      return Promise.reject(new Error(`No archive response for ${agentId}`));
    }
    return response();
  }
}

interface ArchiveActionsHarness {
  client: ArchiveActionsClient;
  states: Map<string, ArchiveState>;
  overlays: Map<string, Parameters<AgentArchiveDirectoryPort["setAgentArchiveOverlay"]>[1]>;
  reconciler: AgentArchiveReconciler;
}

const runtimeHarness: { current: ArchiveActionsHarness | null } = { current: null };

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => {
    const harness = runtimeHarness.current;
    if (!harness) throw new Error("archive action runtime harness is not initialized");
    return {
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

function createHarness(): ArchiveActionsHarness {
  const client = new ArchiveActionsClient();
  const states = new Map<string, ArchiveState>([
    [PRIMARY_AGENT_ID, "active"],
    [SECONDARY_AGENT_ID, "active"],
  ]);
  const overlays = new Map<
    string,
    Parameters<AgentArchiveDirectoryPort["setAgentArchiveOverlay"]>[1]
  >();
  let reconciler!: AgentArchiveReconciler;
  const directory: AgentArchiveDirectoryPort = {
    getObservedAgent: () => undefined,
    getObservedArchiveState: (agentId) => states.get(agentId),
    setAgentArchiveOverlay: (agentId, overlay) => {
      if (overlay === null) {
        overlays.delete(agentId);
      } else {
        overlays.set(agentId, overlay);
      }
    },
    commitObservedAgentArchived: (agentId, archivedAt) => {
      expect(archivedAt).toMatch(/^2026-07-01T/);
      states.set(agentId, "archived");
      reconciler.onObservedAgentsChanged(SERVER_ID, [agentId]);
    },
    commitObservedAgentActive: (agentId) => {
      states.set(agentId, "active");
    },
  };

  reconciler = createAgentArchiveReconciler({
    getDirectory: () => directory,
    getClient: () => client,
    isConnected: () => true,
    getServerInfo: () => ({ features: { unarchiveAgent: false } }),
    refreshDirectory: async () => undefined,
  });
  return { client, states, overlays, reconciler };
}

describe("public archive actions with the host-runtime reconciler", () => {
  beforeEach(() => {
    runtimeHarness.current = createHarness();
  });

  afterEach(() => {
    runtimeHarness.current?.reconciler.dispose();
    runtimeHarness.current = null;
  });

  it("coalesces duplicate approval while rejecting a concurrent denied archive", async () => {
    const harness = runtimeHarness.current!;
    const primary = deferred<ArchiveResult>();
    const secondary = deferred<ArchiveResult>();
    harness.client.setResponse(PRIMARY_AGENT_ID, () => primary.promise);
    harness.client.setResponse(SECONDARY_AGENT_ID, () => secondary.promise);

    const firstPrimary = archiveAgent({ serverId: SERVER_ID, agentId: PRIMARY_AGENT_ID });
    const duplicatePrimary = archiveAgent({ serverId: SERVER_ID, agentId: PRIMARY_AGENT_ID });
    const deniedSecondary = archiveAgent({ serverId: SERVER_ID, agentId: SECONDARY_AGENT_ID });

    await waitFor(() => {
      expect(harness.reconciler.getPendingArchiveKeys()).toEqual(
        new Set([`${SERVER_ID}:${PRIMARY_AGENT_ID}`, `${SERVER_ID}:${SECONDARY_AGENT_ID}`]),
      );
    });
    expect(harness.client.calls).toEqual([PRIMARY_AGENT_ID, SECONDARY_AGENT_ID]);
    expect(harness.overlays.get(PRIMARY_AGENT_ID)?.desired).toBe("archived");
    expect(harness.overlays.get(SECONDARY_AGENT_ID)?.desired).toBe("archived");
    expect(harness.states.get(PRIMARY_AGENT_ID)).toBe("active");
    expect(harness.states.get(SECONDARY_AGENT_ID)).toBe("active");

    secondary.reject(new Error("archive denied by host"));
    await expect(deniedSecondary).rejects.toThrow("archive denied by host");
    expect(harness.states.get(SECONDARY_AGENT_ID)).toBe("active");
    expect(harness.overlays.has(SECONDARY_AGENT_ID)).toBe(false);
    expect(harness.reconciler.getPendingArchiveKeys()).toEqual(
      new Set([`${SERVER_ID}:${PRIMARY_AGENT_ID}`]),
    );

    primary.resolve({ archivedAt: "2026-07-01T01:00:00.000Z" });
    await Promise.all([firstPrimary, duplicatePrimary]);
    expect(harness.client.calls).toEqual([PRIMARY_AGENT_ID, SECONDARY_AGENT_ID]);
    expect(harness.states.get(PRIMARY_AGENT_ID)).toBe("archived");
    expect(harness.overlays.has(PRIMARY_AGENT_ID)).toBe(false);
    expect(harness.reconciler.getPendingArchiveKeys()).toEqual(new Set());
  });

  it("retries a rejected public archive and converges the visible state", async () => {
    const harness = runtimeHarness.current!;
    const failed = deferred<ArchiveResult>();
    const recovered = deferred<ArchiveResult>();
    let attempt = 0;
    harness.client.setResponse(PRIMARY_AGENT_ID, () => {
      attempt += 1;
      return attempt === 1 ? failed.promise : recovered.promise;
    });

    const firstAttempt = archiveAgent({ serverId: SERVER_ID, agentId: PRIMARY_AGENT_ID });
    await waitFor(() => expect(harness.overlays.get(PRIMARY_AGENT_ID)?.desired).toBe("archived"));
    failed.reject(new Error("temporary archive failure"));
    await expect(firstAttempt).rejects.toThrow("temporary archive failure");
    expect(harness.states.get(PRIMARY_AGENT_ID)).toBe("active");
    expect(harness.overlays.has(PRIMARY_AGENT_ID)).toBe(false);
    expect(harness.reconciler.getPendingArchiveKeys()).toEqual(new Set());

    const retry = archiveAgent({ serverId: SERVER_ID, agentId: PRIMARY_AGENT_ID });
    await waitFor(() => expect(harness.client.calls).toEqual([PRIMARY_AGENT_ID, PRIMARY_AGENT_ID]));
    recovered.resolve({ archivedAt: "2026-07-01T02:00:00.000Z" });
    await retry;

    expect(harness.states.get(PRIMARY_AGENT_ID)).toBe("archived");
    expect(harness.overlays.has(PRIMARY_AGENT_ID)).toBe(false);
    expect(harness.reconciler.getPendingArchiveKeys()).toEqual(new Set());
  });

  it("clears a host's pending archive and removes its optimistic projection before a late result", async () => {
    const harness = runtimeHarness.current!;
    const response = deferred<ArchiveResult>();
    harness.client.setResponse(PRIMARY_AGENT_ID, () => response.promise);

    const archivePromise = archiveAgent({ serverId: SERVER_ID, agentId: PRIMARY_AGENT_ID });
    await waitFor(() =>
      expect(harness.reconciler.getPendingArchiveKeys()).toEqual(
        new Set([`${SERVER_ID}:${PRIMARY_AGENT_ID}`]),
      ),
    );
    harness.reconciler.clearForServer(SERVER_ID);

    await archivePromise;
    expect(harness.reconciler.getPendingArchiveKeys()).toEqual(new Set());
    expect(harness.overlays.has(PRIMARY_AGENT_ID)).toBe(false);
    expect(harness.states.get(PRIMARY_AGENT_ID)).toBe("active");

    response.resolve({ archivedAt: "2026-07-01T03:00:00.000Z" });
    await response.promise;
    expect(harness.reconciler.getPendingArchiveKeys()).toEqual(new Set());
    expect(harness.overlays.has(PRIMARY_AGENT_ID)).toBe(false);
    expect(harness.states.get(PRIMARY_AGENT_ID)).toBe("archived");
  });
});
