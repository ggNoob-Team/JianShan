import { DaemonConnectionError } from "@getpaseo/client/internal/daemon-client";
import type { ProviderSubagentDescriptorPayload } from "@getpaseo/protocol/messages";
import { afterEach, describe, expect, test } from "vitest";

import {
  archiveProviderSubagentsOptimistic,
  providerSubagentKey,
  refreshProviderSubagents,
  useProviderSubagentStore,
} from "./provider-store";

const PARENT_ID = "parent-1";
const SERVER_A = "server-a";
const SERVER_B = "server-b";

function descriptor(
  id: string,
  parentAgentId = PARENT_ID,
  overrides: Partial<ProviderSubagentDescriptorPayload> = {},
): ProviderSubagentDescriptorPayload {
  return {
    id,
    parentAgentId,
    provider: "codex",
    title: id,
    description: null,
    status: "completed",
    createdAt: "2026-12-29T10:00:00.000Z",
    updatedAt: "2026-12-29T10:00:01.000Z",
    toolCallId: id,
    ...overrides,
  };
}

function listResponse(parentAgentId: string, subagents: ProviderSubagentDescriptorPayload[]) {
  return {
    requestId: "request-1",
    parentAgentId,
    subagents,
    error: null,
  };
}

afterEach(() => {
  useProviderSubagentStore.setState({
    descriptors: new Map(),
    timelines: new Map(),
    hiddenFromTrack: new Set(),
    pendingArchivedIds: new Set(),
    archiveFenceByParent: new Map(),
    trackedParents: new Set(),
  });
});

describe("provider subagent store upstream behavior", () => {
  test("notifies a real store subscriber and stops notifying after unsubscribe", () => {
    const notifications: number[] = [];
    const unsubscribe = useProviderSubagentStore.subscribe((state) => {
      notifications.push(state.descriptors.size);
    });
    const store = useProviderSubagentStore.getState();

    store.applyUpdate(SERVER_A, { kind: "upsert", subagent: descriptor("child-a") });
    store.applyUpdate(SERVER_A, { kind: "upsert", subagent: descriptor("child-b") });
    unsubscribe();
    store.applyUpdate(SERVER_A, { kind: "upsert", subagent: descriptor("child-c") });

    expect(notifications).toEqual([1, 2]);
  });

  test("deduplicates an in-flight refresh and clears it after a rejected request", async () => {
    let calls = 0;
    let rejectFirst!: (error: Error) => void;
    const client = {
      listProviderSubagents: async (parentAgentId: string) => {
        calls += 1;
        if (calls === 1) {
          return new Promise<ReturnType<typeof listResponse>>((_, reject) => {
            rejectFirst = reject;
          });
        }
        return listResponse(parentAgentId, [descriptor("recovered-child")]);
      },
    };

    const first = refreshProviderSubagents(client, SERVER_A, PARENT_ID);
    const duplicate = refreshProviderSubagents(client, SERVER_A, PARENT_ID);
    expect(duplicate).toBe(first);
    expect(calls).toBe(1);

    rejectFirst(new Error("temporary disconnect"));
    await expect(first).rejects.toThrow("temporary disconnect");
    await expect(duplicate).rejects.toThrow("temporary disconnect");

    await refreshProviderSubagents(client, SERVER_A, PARENT_ID);
    expect(calls).toBe(2);
    expect(
      useProviderSubagentStore
        .getState()
        .descriptors.has(providerSubagentKey(SERVER_A, PARENT_ID, "recovered-child")),
    ).toBe(true);
  });

  test("does not let an older descriptor event rewind a newer live status", () => {
    const store = useProviderSubagentStore.getState();
    const key = providerSubagentKey(SERVER_A, PARENT_ID, "child-race");
    store.applyUpdate(SERVER_A, {
      kind: "upsert",
      subagent: descriptor("child-race", PARENT_ID, {
        status: "running",
        updatedAt: "2026-12-29T10:00:03.000Z",
        archivedAt: null,
      }),
    });
    store.applyUpdate(SERVER_A, {
      kind: "upsert",
      subagent: descriptor("child-race", PARENT_ID, {
        status: "failed",
        updatedAt: "2026-12-29T10:00:02.000Z",
        archivedAt: "2026-12-29T10:00:02.000Z",
      }),
    });

    expect(useProviderSubagentStore.getState().descriptors.get(key)).toMatchObject({
      status: "running",
      updatedAt: "2026-12-29T10:00:03.000Z",
      archivedAt: null,
    });
  });

  test("keeps same child identities isolated across hosts during list replacement", () => {
    const store = useProviderSubagentStore.getState();
    store.applyUpdate(SERVER_A, {
      kind: "upsert",
      subagent: descriptor("shared-child", PARENT_ID, { title: "Host A" }),
    });
    store.applyUpdate(SERVER_B, {
      kind: "upsert",
      subagent: descriptor("shared-child", PARENT_ID, { title: "Host B" }),
    });

    store.replaceList(SERVER_A, PARENT_ID, [
      descriptor("shared-child", PARENT_ID, {
        title: "Host A refreshed",
        updatedAt: "2026-12-29T10:00:02.000Z",
      }),
    ]);

    expect(
      useProviderSubagentStore
        .getState()
        .descriptors.get(providerSubagentKey(SERVER_A, PARENT_ID, "shared-child"))?.title,
    ).toBe("Host A refreshed");
    expect(
      useProviderSubagentStore
        .getState()
        .descriptors.get(providerSubagentKey(SERVER_B, PARENT_ID, "shared-child"))?.title,
    ).toBe("Host B");
  });

  test("rolls back pending archive state when the host client is unavailable", async () => {
    const store = useProviderSubagentStore.getState();
    const child = descriptor("offline-child");
    const key = providerSubagentKey(SERVER_A, PARENT_ID, child.id);
    store.applyUpdate(SERVER_A, { kind: "upsert", subagent: child });

    const result = await archiveProviderSubagentsOptimistic({
      client: null,
      supportsProviderSubagentArchive: true,
      serverId: SERVER_A,
      parentAgentId: PARENT_ID,
      subagentIds: [child.id],
    });

    expect(result.archivedIds).toEqual([]);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]?.error).toBeInstanceOf(DaemonConnectionError);
    expect(useProviderSubagentStore.getState().pendingArchivedIds.has(key)).toBe(false);
    expect(useProviderSubagentStore.getState().descriptors.get(key)?.archivedAt).toBeUndefined();
  });
});
