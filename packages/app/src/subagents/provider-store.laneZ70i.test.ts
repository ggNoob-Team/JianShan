import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderSubagentDescriptorPayload } from "@getpaseo/protocol/messages";
import {
  providerSubagentKey,
  refreshProviderSubagents,
  resyncProviderSubagents,
  useProviderSubagentStore,
} from "./provider-store";

const SERVER_ID = "server-1";

function child(
  id: string,
  parentAgentId: string,
  status: ProviderSubagentDescriptorPayload["status"],
): ProviderSubagentDescriptorPayload {
  return {
    id,
    parentAgentId,
    provider: "codex",
    title: id,
    description: null,
    status,
    createdAt: "2026-12-28T10:00:00.000Z",
    updatedAt: "2026-12-28T10:00:00.000Z",
    toolCallId: id,
  };
}

afterEach(() => {
  useProviderSubagentStore.setState({
    descriptors: new Map(),
    timelines: new Map(),
    hiddenFromTrack: new Set(),
    trackedParents: new Set(),
  });
});

describe("provider subagent refresh recovery", () => {
  it("clears the in-flight request after failure so a later refresh can recover", async () => {
    let calls = 0;
    const client = {
      listProviderSubagents: vi.fn(async (parentAgentId: string) => {
        calls += 1;
        if (calls === 1) throw new Error("temporary disconnect");
        return {
          requestId: "request-2",
          parentAgentId,
          subagents: [child("child", parentAgentId, "running")],
          error: null,
        };
      }),
    };

    await expect(refreshProviderSubagents(client, SERVER_ID, "parent")).rejects.toThrow(
      "temporary disconnect",
    );
    await refreshProviderSubagents(client, SERVER_ID, "parent");

    expect(client.listProviderSubagents).toHaveBeenCalledTimes(2);
    expect(
      useProviderSubagentStore
        .getState()
        .descriptors.get(providerSubagentKey(SERVER_ID, "parent", "child"))?.status,
    ).toBe("running");
  });

  it("resyncs every tracked parent independently when one list still fails", async () => {
    const failedParent = "failed-parent";
    const recoveredParent = "recovered-parent";
    useProviderSubagentStore.getState().trackParent(SERVER_ID, failedParent);
    useProviderSubagentStore.getState().trackParent(SERVER_ID, recoveredParent);

    const client = {
      listProviderSubagents: vi.fn(async (parentAgentId: string) => {
        if (parentAgentId === failedParent) throw new Error("parent unavailable");
        return {
          requestId: "reconnect",
          parentAgentId,
          subagents: [child("child", parentAgentId, "completed")],
          error: null,
        };
      }),
    };

    await expect(resyncProviderSubagents(client, SERVER_ID)).resolves.toBeUndefined();

    expect(client.listProviderSubagents).toHaveBeenCalledTimes(2);
    expect(
      useProviderSubagentStore
        .getState()
        .descriptors.get(providerSubagentKey(SERVER_ID, recoveredParent, "child"))?.status,
    ).toBe("completed");
    expect(
      useProviderSubagentStore
        .getState()
        .descriptors.has(providerSubagentKey(SERVER_ID, failedParent, "child")),
    ).toBe(false);
  });
});
