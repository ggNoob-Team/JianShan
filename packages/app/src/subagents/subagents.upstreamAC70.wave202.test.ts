import { describe, expect, it } from "vitest";
import type { Agent } from "@/stores/session-store";
import type { AgentAddress } from "@getpaseo/protocol/addresses";
import type { ProviderSubagentRow, PaseoSubagentRow } from "./select";
import { createOpenAgentTabLabelReconciler } from "./use-open-agent-tab-labels";
import { createArchiveFinishedSubagents, type ManagedSubagentSnapshot } from "./archive-finished";

const LABEL = "paseo.open-agent-tab.client-wave202";

function agent(input: { id: string; parentAgentId: string | null; open?: boolean }): Agent {
  return {
    serverId: "server-1",
    id: input.id,
    provider: "codex",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: new Date(),
    updatedAt: new Date(),
    lastUserMessageAt: null,
    lastActivityAt: new Date(),
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: input.id,
    cwd: "/repo",
    model: null,
    parentAgentId: input.parentAgentId,
    labels: input.open ? { [LABEL]: "true" } : {},
  };
}

function paseoRow(id: string): PaseoSubagentRow {
  return {
    kind: "paseo",
    address: { serverId: "server-1", agentId: id },
    id,
    provider: "codex",
    title: id,
    description: null,
    subtitle: null,
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    requiresAttention: false,
    createdAt: new Date(),
  };
}
function providerRow(id: string): ProviderSubagentRow {
  return {
    kind: "provider",
    id,
    parentAgentId: "parent",
    provider: "codex",
    title: id,
    description: null,
    subtitle: null,
    status: "completed",
    requiresAttention: false,
    createdAt: new Date(),
  };
}
function managed(
  id: string,
  status: ManagedSubagentSnapshot["status"] = "idle",
): ManagedSubagentSnapshot {
  return { id, status, parentAgentId: "parent", archivedAt: null };
}

describe("subagents upstream AC70 wave202", () => {
  it("syncs an open-tab label and disposes cleanly", async () => {
    let connected = true;
    let attempts = 0;
    const child = agent({ id: "child", parentAgentId: "parent" });
    const parent = agent({ id: "parent", parentAgentId: null });
    const lookupAgent = (id: string): Agent | null => {
      if (id === "child") return child;
      if (id === "parent") return parent;
      return null;
    };
    const reconciler = createOpenAgentTabLabelReconciler({
      label: LABEL,
      getAgent: lookupAgent,
      getClient: () => ({
        updateAgent: async (_id, patch) => {
          attempts += 1;
          if (patch.labels) {
            child.labels = { ...child.labels, ...patch.labels };
          }
        },
      }),
      isConnected: () => connected,
    });
    reconciler.setDesired("child", "open");
    expect(reconciler.getEntry("child")?.phase).toBe("in_flight");
    reconciler.flush();
    await reconciler.whenSettled("child");
    expect(attempts).toBe(1);
    expect(child.labels[LABEL]).toBe("true");
    expect(reconciler.getEntry("child")).toBeUndefined();
    reconciler.dispose();
  });

  it("archives eligible managed and provider rows, reports failures, then retries only failed rows", async () => {
    const settled = new Map<string, Promise<void>>();
    const resolvers = new Map<string, () => void>();
    const state = new Map([["managed", managed("managed")]]);
    const archived: AgentAddress[] = [];
    let providerAttempt = 0;
    const service = createArchiveFinishedSubagents([paseoRow("managed"), providerRow("provider")], {
      parentAgentId: "parent",
      getManagedSubagent: (address) => state.get(address.agentId),
      archiveManagedSubagentsBatch: (items) =>
        items.forEach(({ address }) => {
          archived.push(address);
          const promise = new Promise<void>((resolve) => resolvers.set(address.agentId, resolve));
          settled.set(address.agentId, promise);
        }),
      whenManagedSubagentSettled: (address) => settled.get(address.agentId) ?? Promise.resolve(),
      archiveProviderSubagents: async (ids) => {
        providerAttempt += 1;
        return providerAttempt === 1
          ? {
              archivedIds: [],
              skippedIds: [],
              dismissedIds: [],
              failures: ids.map((id) => ({ id, error: new Error("provider failed") })),
            }
          : { archivedIds: [...ids], skippedIds: [], dismissedIds: [], failures: [] };
      },
    });
    const first = service.archiveFinished();
    resolvers.get("managed")?.();
    await expect(first).resolves.toMatchObject({
      archivedPaseoIds: ["managed"],
      failures: [{ id: "provider" }],
    });
    expect(service.getState().status).toEqual({ kind: "failed", failedCount: 1, totalCount: 1 });
    service.setRows([providerRow("provider")]);
    const second = await service.archiveFinished();
    expect(second.archivedProviderIds).toEqual(["provider"]);
    expect(second.failures).toEqual([]);
  });
});
