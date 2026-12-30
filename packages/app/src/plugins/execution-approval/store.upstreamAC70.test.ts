import { afterEach, describe, expect, it } from "vitest";
import { PluginExecutionApprovals } from "./store";
import type { PluginExecutionApprovalStorage } from "./storage";

class OfflineApprovalStorage implements PluginExecutionApprovalStorage {
  readonly values = new Map<string, string>();

  async getItem(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }

  async setItem(key: string, value: string): Promise<void> {
    this.values.set(key, value);
  }

  async removeItem(key: string): Promise<void> {
    this.values.delete(key);
  }
}

describe("PluginExecutionApprovals upstream AC70", () => {
  afterEach(() => {
    // Each test owns its in-memory storage and approval store.
  });

  it("presents a sequential review batch and applies explicit allow and deny decisions", async () => {
    const approvals = new PluginExecutionApprovals(new OfflineApprovalStorage());
    await approvals.load();
    approvals.reconcileHostPlugins("host-a", ["alpha", "beta"]);

    const first = approvals.getQueueState();
    expect(first).toMatchObject({
      current: { serverId: "host-a", pluginId: "alpha" },
      pendingCount: 2,
      step: 1,
      totalInBatch: 2,
    });
    approvals.answer(first.current!.id, "approved");
    expect(approvals.isApproved("host-a", "alpha")).toBe(true);

    const second = approvals.getQueueState();
    expect(second.current?.pluginId).toBe("beta");
    approvals.answer(second.current!.id, "declined");
    expect(approvals.getQueueState()).toEqual({
      current: null,
      pendingCount: 0,
      step: 0,
      totalInBatch: 0,
    });
    expect(approvals.isApproved("host-a", "beta")).toBe(false);
    expect(approvals.getDecision("host-a", "beta")).toBe("declined");
  });

  it("deduplicates repeated plugin reconciliation and ignores an answer for an older request", async () => {
    const approvals = new PluginExecutionApprovals(new OfflineApprovalStorage());
    await approvals.load();
    approvals.reconcileHostPlugins("host-a", ["alpha"]);
    const request = approvals.getQueueState().current;
    expect(request?.pluginId).toBe("alpha");

    approvals.reconcileHostPlugins("host-a", ["alpha"]);
    expect(approvals.getQueueState().pendingCount).toBe(1);
    approvals.answer(request!.id + 1, "approved");
    expect(approvals.getDecision("host-a", "alpha")).toBeNull();
    approvals.answer(request!.id, "approved");
    expect(approvals.isApproved("host-a", "alpha")).toBe(true);
  });

  it("dismisses a review batch and re-queues an unreviewed plugin after cancellation", async () => {
    const approvals = new PluginExecutionApprovals(new OfflineApprovalStorage());
    await approvals.load();
    approvals.reconcileHostPlugins("host-a", ["alpha", "beta"]);
    const active = approvals.getQueueState().current!;
    approvals.dismissQueue();
    expect(approvals.getQueueState().current).toBeNull();
    expect(approvals.getDecision("host-a", "alpha")).toBe("declined");
    expect(approvals.getDecision("host-a", "beta")).toBe("declined");

    approvals.clearPlugin("host-a", "beta");
    approvals.reconcileHostPlugins("host-a", ["alpha", "beta"]);
    expect(approvals.getQueueState().current?.pluginId).toBe("beta");
    expect(approvals.getQueueState().current?.id).not.toBe(active.id);
  });

  it("persists decisions, survives reload, and clears a host without leaking its approval", async () => {
    const storage = new OfflineApprovalStorage();
    const approvals = new PluginExecutionApprovals(storage);
    await approvals.load();
    approvals.setDecision("host-a", "alpha", "approved");
    approvals.setDecision("host-a", "beta", "declined");
    await approvals.flushPersistence();

    const reloaded = new PluginExecutionApprovals(storage);
    await reloaded.load();
    expect(reloaded.getDecision("host-a", "alpha")).toBe("approved");
    expect(reloaded.getEffectiveDecision("host-a", "beta")).toBe("declined");

    reloaded.clearHost("host-a");
    await reloaded.flushPersistence();
    const clean = new PluginExecutionApprovals(storage);
    await clean.load();
    expect(clean.getDecision("host-a", "alpha")).toBeNull();
    expect(clean.getDecision("host-a", "beta")).toBeNull();
  });
});
