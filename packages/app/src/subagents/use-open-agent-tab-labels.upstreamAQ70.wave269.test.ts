/** @vitest-environment jsdom */
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import {
  getOpenAgentTabLabel,
  PARENT_AGENT_ID_LABEL,
  PARENT_SERVER_ID_LABEL,
} from "@getpaseo/protocol/agent-labels";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { useSessionStore, type Agent } from "@/stores/session-store";
import type { WorkspaceTab } from "@/workspace-tabs/model";
import {
  createOpenAgentTabLabelReconciler,
  useOpenAgentTabLabels,
} from "./use-open-agent-tab-labels";

const serverId = "aq269-server";
const workspaceId = "aq269-workspace";
const clientId = "aq269-client";
const label = getOpenAgentTabLabel(clientId);
const timestamp = new Date("2026-12-30T00:00:00.000Z");

function agent(
  id: string,
  parentAgentId: string | null,
  labels: Record<string, string> = {},
): Agent {
  return {
    serverId,
    id,
    provider: "codex",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: timestamp,
    updatedAt: timestamp,
    lastUserMessageAt: null,
    lastActivityAt: timestamp,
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
    title: id,
    cwd: "/offline/project",
    workspaceId,
    model: null,
    thinkingOptionId: undefined,
    requiresAttention: false,
    attentionReason: null,
    attentionTimestamp: null,
    archivedAt: null,
    parentAgentId,
    labels: {
      ...(parentAgentId
        ? { [PARENT_AGENT_ID_LABEL]: parentAgentId, [PARENT_SERVER_ID_LABEL]: serverId }
        : {}),
      ...labels,
    },
    projectPlacement: null,
  };
}

function tab(agentId: string): WorkspaceTab {
  return { tabId: `tab-${agentId}`, target: { kind: "agent", agentId }, createdAt: 1 };
}

beforeEach(() => useSessionStore.getState().initializeSession(serverId, null));
afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession(serverId);
});

describe("useOpenAgentTabLabels upstream AQ70 Wave269", () => {
  test("deduplicates desired writes and cleans the reconciler", async () => {
    const child = agent("child", "parent");
    const parent = agent("parent", null);
    const writes: string[] = [];
    const reconciler = createOpenAgentTabLabelReconciler({
      label,
      getAgent: (id) => ({ child, parent })[id] ?? null,
      getClient: () => ({
        updateAgent: async (id, patch) => {
          writes.push(`${id}:${patch.labels?.[label]}`);
          if (patch.labels && id === "child") child.labels = { ...child.labels, ...patch.labels };
        },
      }),
      isConnected: () => true,
    });

    reconciler.setDesired("child", "open");
    reconciler.setDesired("child", "open");
    reconciler.flush();
    await reconciler.whenSettled("child");
    expect(writes).toEqual(["child:true"]);
    reconciler.dispose();
    expect(reconciler.getEntry("child")).toBeUndefined();
  });

  test("holds a disconnected write, then flushes it exactly once after reconnect", async () => {
    let connected = false;
    const child = agent("child", "parent");
    const parent = agent("parent", null);
    const writes: string[] = [];
    const reconciler = createOpenAgentTabLabelReconciler({
      label,
      getAgent: (id) => ({ child, parent })[id] ?? null,
      getClient: () => ({
        updateAgent: async (id, patch) => {
          writes.push(`${id}:${patch.labels?.[label]}`);
          if (patch.labels) child.labels = { ...child.labels, ...patch.labels };
        },
      }),
      isConnected: () => connected,
    });

    reconciler.setDesired("child", "open");
    await waitFor(() => expect(reconciler.getEntry("child")?.phase).toBe("scheduled"));
    expect(writes).toEqual([]);
    expect(reconciler.getEntry("child")?.desired).toBe("open");

    connected = true;
    reconciler.flush();
    await reconciler.whenSettled("child");
    expect(writes).toEqual(["child:true"]);
    expect(reconciler.getEntry("child")).toBeUndefined();
    reconciler.dispose();
  });

  test("renderHook marks only open same-workspace child tabs and cleans pending state on unmount", async () => {
    const parent = agent("parent", null);
    const child = agent("child", "parent");
    const root = agent("root", null);
    useSessionStore.getState().setAgents(
      serverId,
      () =>
        new Map([
          [parent.id, parent],
          [child.id, child],
          [root.id, root],
        ]),
    );
    const writes: Array<{ id: string; labels: Record<string, string> | undefined }> = [];
    const client = {
      updateAgent: vi.fn<DaemonClient["updateAgent"]>(async (id, patch) => {
        writes.push({ id, labels: patch.labels });
      }),
    };
    const getClientId = vi.fn(async () => clientId);
    const { unmount } = renderHook(() =>
      useOpenAgentTabLabels({
        client,
        serverId,
        workspaceId,
        tabs: [tab("child"), tab("root")],
        closingTabIds: new Set(),
        enabled: true,
        isConnected: true,
        getClientId,
      }),
    );
    await waitFor(() => expect(writes).toEqual([{ id: "child", labels: { [label]: "true" } }]));
    unmount();
    expect(client.updateAgent).toHaveBeenCalledTimes(1);
  });

  test("closes a previously tracked child and ignores cross-host children", async () => {
    const parent = agent("parent", null);
    const child = agent("child", "parent", { [label]: "true" });
    const crossHost = agent("cross", "parent", {
      [label]: "true",
      [PARENT_SERVER_ID_LABEL]: "other-server",
    });
    useSessionStore.getState().setAgents(
      serverId,
      () =>
        new Map([
          [parent.id, parent],
          [child.id, child],
          [crossHost.id, crossHost],
        ]),
    );
    const writes: Array<{ id: string; labels: Record<string, string> | undefined }> = [];
    const client = {
      updateAgent: vi.fn<DaemonClient["updateAgent"]>(async (id, patch) => {
        writes.push({ id, labels: patch.labels });
      }),
    };
    const props = {
      client,
      serverId,
      workspaceId,
      tabs: [tab("child"), tab("cross")],
      closingTabIds: new Set<string>(),
      enabled: true,
      isConnected: true,
      getClientId: async () => clientId,
    };
    const { rerender } = renderHook((input: typeof props) => useOpenAgentTabLabels(input), {
      initialProps: props,
    });
    await waitFor(() => expect(writes).toEqual([]));
    rerender({ ...props, tabs: [] });
    await waitFor(() => expect(writes).toEqual([{ id: "child", labels: { [label]: "false" } }]));
    expect(writes.some((write) => write.id === "cross")).toBe(false);
  });
});
