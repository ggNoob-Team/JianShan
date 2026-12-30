import { describe, expect, test } from "vitest";
import { WorkspaceLabelManagerModel, WorkspaceLabelPickerModel } from "./internal/workflow-model";

describe("workspace label workflow model recovery", () => {
  test("deduplicates concurrent toggles by label and returns the original operation", async () => {
    let releaseMutation!: () => void;
    const calls: Array<{
      label: { name: string; color: string };
      assigned: boolean;
    }> = [];
    const mutation = new Promise<void>((resolve) => {
      releaseMutation = resolve;
    });
    const label = { name: "Urgent", color: "red" as const };
    const model = new WorkspaceLabelPickerModel({
      mutate: async (input) => {
        calls.push(input);
        await mutation;
      },
    });
    model.sync({ labels: [label], assigned: [], online: true });

    const first = model.toggle(label, true);
    const repeated = model.toggle(label, false);

    expect(repeated).toBe(first);
    expect(calls).toEqual([{ label, assigned: true }]);
    expect(model.snapshot()).toEqual({
      rows: [{ name: "Urgent", color: "red", assigned: false }],
      error: null,
      online: true,
      pendingNames: ["urgent"],
    });

    releaseMutation();
    expect(await first).toBe(true);
    expect(await repeated).toBe(true);
    expect(model.snapshot()).toEqual({
      rows: [{ name: "Urgent", color: "red", assigned: false }],
      error: null,
      online: true,
      pendingNames: [],
    });
  });

  test("failed save keeps the typed draft and a retry closes it after success", async () => {
    let fail = true;
    const updates: Array<{
      serverId: string;
      name: string;
      newName?: string;
      color?: string;
    }> = [];
    const model = new WorkspaceLabelManagerModel({
      update: async (input) => {
        updates.push(input);
        if (fail) throw new Error("save failed");
        return {};
      },
      inspectDelete: async () => ({ affectedWorkspaceCount: 0 }),
      delete: async () => undefined,
    });
    model.syncHosts([
      {
        serverId: "host-a",
        label: "Alpha",
        status: "online",
        labels: [{ name: "Urgent", color: "red" }],
      },
    ]);
    model.edit({ name: "Urgent", color: "red" });
    model.setDraftName("Priority");
    model.setDraftColor("amber");

    await model.save();

    expect(model.snapshot()).toMatchObject({
      serverId: "host-a",
      draft: { name: "Urgent", draftName: "Priority", color: "amber" },
      editing: { name: "Urgent", color: "red" },
      dirty: true,
      error: "save failed",
      pending: false,
    });
    expect(updates).toEqual([
      { serverId: "host-a", name: "Urgent", newName: "Priority", color: "amber" },
    ]);

    fail = false;
    await model.save();

    expect(updates).toEqual([
      { serverId: "host-a", name: "Urgent", newName: "Priority", color: "amber" },
      { serverId: "host-a", name: "Urgent", newName: "Priority", color: "amber" },
    ]);
    expect(model.snapshot()).toMatchObject({
      draft: null,
      editing: null,
      error: null,
      pending: false,
    });
  });

  test("failed delete preserves the draft and a retry removes it after confirmation", async () => {
    let fail = true;
    const inspections: Array<{ serverId: string; name: string }> = [];
    const deletions: Array<{ serverId: string; name: string }> = [];
    const confirmations: number[] = [];
    const model = new WorkspaceLabelManagerModel({
      update: async () => ({}),
      inspectDelete: async (input) => {
        inspections.push(input);
        return { affectedWorkspaceCount: 3 };
      },
      delete: async (input) => {
        deletions.push(input);
        if (fail) throw new Error("delete failed");
      },
    });
    model.syncHosts([
      {
        serverId: "host-a",
        label: "Alpha",
        status: "online",
        labels: [{ name: "Urgent", color: "red" }],
      },
    ]);
    model.edit({ name: "Urgent", color: "red" });
    model.setDraftName("Priority");
    model.setDraftColor("amber");

    await model.delete(async (affectedWorkspaceCount) => {
      confirmations.push(affectedWorkspaceCount);
      return true;
    });

    expect(inspections).toEqual([{ serverId: "host-a", name: "Urgent" }]);
    expect(deletions).toEqual([{ serverId: "host-a", name: "Urgent" }]);
    expect(confirmations).toEqual([3]);
    expect(model.snapshot()).toMatchObject({
      draft: { name: "Urgent", draftName: "Priority", color: "amber" },
      editing: { name: "Urgent", color: "red" },
      dirty: true,
      error: "delete failed",
      pending: false,
    });

    fail = false;
    await model.delete(async (affectedWorkspaceCount) => {
      confirmations.push(affectedWorkspaceCount);
      return true;
    });

    expect(inspections).toEqual([
      { serverId: "host-a", name: "Urgent" },
      { serverId: "host-a", name: "Urgent" },
    ]);
    expect(deletions).toEqual([
      { serverId: "host-a", name: "Urgent" },
      { serverId: "host-a", name: "Urgent" },
    ]);
    expect(confirmations).toEqual([3, 3]);
    expect(model.snapshot()).toMatchObject({
      draft: null,
      editing: null,
      error: null,
      pending: false,
    });
  });

  test("cancel preserves the query, while reset clears the query and draft", () => {
    const model = new WorkspaceLabelManagerModel({
      update: async () => ({}),
      inspectDelete: async () => ({ affectedWorkspaceCount: 0 }),
      delete: async () => undefined,
    });
    model.syncHosts([
      {
        serverId: "host-a",
        label: "Alpha",
        status: "online",
        labels: [
          { name: "Urgent", color: "red" },
          { name: "Backend", color: "amber" },
          { name: "Personal", color: "sky" },
        ],
      },
    ]);

    model.setQuery(" ur ");
    expect(model.snapshot()).toMatchObject({
      query: " ur ",
      labels: [{ name: "Urgent", color: "red" }],
    });

    model.edit({ name: "Urgent", color: "red" });
    model.setDraftName("Priority");
    model.setDraftColor("amber");
    model.cancelEdit();
    expect(model.snapshot()).toMatchObject({
      query: " ur ",
      labels: [{ name: "Urgent", color: "red" }],
      draft: null,
      editing: null,
      error: null,
      pending: false,
    });

    model.setQuery("back");
    model.edit({ name: "Backend", color: "amber" });
    model.setDraftName("API");
    model.reset();
    expect(model.snapshot()).toEqual({
      hosts: [
        {
          serverId: "host-a",
          label: "Alpha",
          status: "online",
          labels: [
            { name: "Urgent", color: "red" },
            { name: "Backend", color: "amber" },
            { name: "Personal", color: "sky" },
          ],
        },
      ],
      serverId: "host-a",
      draft: null,
      query: "",
      error: null,
      pending: false,
      host: {
        serverId: "host-a",
        label: "Alpha",
        status: "online",
        labels: [
          { name: "Urgent", color: "red" },
          { name: "Backend", color: "amber" },
          { name: "Personal", color: "sky" },
        ],
      },
      labels: [
        { name: "Urgent", color: "red" },
        { name: "Backend", color: "amber" },
        { name: "Personal", color: "sky" },
      ],
      editing: null,
      dirty: false,
    });
  });
});
