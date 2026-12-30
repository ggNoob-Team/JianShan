import { describe, expect, it } from "vitest";
import type { WorkspaceLabelListPayload } from "@getpaseo/client/internal/daemon-client";
import type { WorkspaceLabelDefinition } from "@getpaseo/protocol/workspace-labels";
import { HostWorkspaceLabelReplica } from "./host-replica";
import { mergeWorkspaceLabelCatalogs } from "./merge";
import { WorkspaceLabelManagerModel, WorkspaceLabelPickerModel } from "./workflow-model";

const red: WorkspaceLabelDefinition = { name: "Blocked", color: "red" };
const blue: WorkspaceLabelDefinition = { name: "Urgent", color: "blue" };
const green: WorkspaceLabelDefinition = { name: "Ready", color: "emerald" };

function listPayload(
  labels: WorkspaceLabelDefinition[],
  mode: "snapshot" | "changes",
  headSeq: number,
): WorkspaceLabelListPayload {
  return {
    requestId: `labels-${headSeq}`,
    labels,
    sync: { mode, removals: [], generation: "generation-1", headSeq },
  };
}

describe("workspace labels upstream D70", () => {
  it("applies snapshots and only accepts contiguous same-generation updates", () => {
    const replica = new HostWorkspaceLabelReplica();
    replica.applyList(listPayload([red, blue], "snapshot", 4));
    expect(replica.snapshot()).toEqual({
      labels: [red, blue],
      cursor: { generation: "generation-1", afterSeq: 4 },
    });
    expect(
      replica.applyUpdate({
        type: "workspace.label.update",
        payload: { generation: "generation-1", seq: 6, kind: "upsert", label: green },
      }),
    ).toBe(false);
    expect(replica.snapshot().labels).toEqual([red, blue]);
    expect(
      replica.applyUpdate({
        type: "workspace.label.update",
        payload: { generation: "generation-1", seq: 5, kind: "upsert", label: green },
      }),
    ).toBe(true);
    expect(replica.snapshot().labels).toEqual([red, blue, green]);
    expect(
      replica.applyUpdate({
        type: "workspace.label.update",
        payload: {
          generation: "generation-1",
          seq: 6,
          kind: "upsert",
          previousName: "Blocked",
          label: { name: "Blocked now", color: "orange" },
        },
      }),
    ).toBe(true);
    expect(replica.snapshot().labels).toEqual([
      { name: "Urgent", color: "blue" },
      green,
      { name: "Blocked now", color: "orange" },
    ]);
  });

  it("merges catalogs with target-host precedence, normalized identity, and stable display order", () => {
    expect(
      mergeWorkspaceLabelCatalogs({
        targetServerId: "host-b",
        catalogs: [
          { serverId: "host-a", labels: [{ name: " urgent ", color: "red" }, red] },
          { serverId: "host-b", labels: [{ name: "URGENT", color: "blue" }, green] },
        ],
      }),
    ).toEqual([red, green, { name: "URGENT", color: "blue" }]);
  });

  it("keeps one picker mutation in flight per label and recovers after failure", async () => {
    let rejectMutation: (error: Error) => void = () => undefined;
    let calls = 0;
    const model = new WorkspaceLabelPickerModel({
      mutate: () => {
        calls += 1;
        return new Promise((_, reject) => {
          rejectMutation = reject;
        });
      },
    });
    model.sync({ labels: [red], assigned: [], online: true });
    const first = model.toggle(red, true);
    const duplicate = model.toggle(red, false);
    expect(duplicate).toBe(first);
    expect(calls).toBe(1);
    expect(model.snapshot()).toEqual({
      rows: [{ name: "Blocked", color: "red", assigned: false }],
      error: null,
      online: true,
      pendingNames: ["blocked"],
    });
    rejectMutation(new Error("mutation failed requestType=workspace.label.update code=OFFLINE"));
    await expect(first).resolves.toBe(false);
    expect(model.snapshot()).toEqual({
      rows: [{ name: "Blocked", color: "red", assigned: false }],
      error: "mutation failed requestType=workspace.label.update code=OFFLINE",
      online: true,
      pendingNames: [],
    });
  });

  it("preserves a failed manager draft, then clears it after a successful save", async () => {
    let shouldFail = true;
    const updates: Array<{
      serverId: string;
      name: string;
      newName?: string;
      color?: WorkspaceLabelDefinition["color"];
    }> = [];
    const model = new WorkspaceLabelManagerModel({
      update: async (input) => {
        updates.push(input);
        if (shouldFail)
          throw new Error("save failed requestType=workspace.label.update code=OFFLINE");
        return { label: { name: input.newName ?? input.name, color: input.color ?? "red" } };
      },
      inspectDelete: async () => ({ affectedWorkspaceCount: 2 }),
      delete: async () => undefined,
    });
    model.syncHosts([{ serverId: "host-a", label: "Host A", status: "online", labels: [red] }]);
    model.edit(red);
    model.setDraftName("Blocked later");
    await model.save();
    expect(model.snapshot()).toMatchObject({
      error: "save failed requestType=workspace.label.update code=OFFLINE",
      pending: false,
      dirty: true,
      draft: { name: "Blocked", draftName: "Blocked later", color: "red" },
    });
    shouldFail = false;
    await model.save();
    expect(updates).toEqual([
      { serverId: "host-a", name: "Blocked", newName: "Blocked later" },
      { serverId: "host-a", name: "Blocked", newName: "Blocked later" },
    ]);
    expect(model.snapshot()).toMatchObject({ error: null, pending: false, draft: null });
  });
});
