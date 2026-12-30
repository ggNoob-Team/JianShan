/**
 * @vitest-environment jsdom
 */

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginExecutionApprovalStorage } from "@/plugins/execution-approval/storage";

const mocks = vi.hoisted(() => {
  const values = new Map<string, string>();
  let removeFailure = false;
  const storage: Pick<PluginExecutionApprovalStorage, "getItem" | "setItem" | "removeItem"> = {
    getItem: async (key) => values.get(key) ?? null,
    setItem: async (key, value) => {
      values.set(key, value);
    },
    removeItem: async (key) => {
      if (removeFailure) throw new Error("offline storage unavailable");
      values.delete(key);
    },
  };
  return {
    storage,
    values,
    setRemoveFailure(value: boolean) {
      removeFailure = value;
    },
  };
});

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: mocks.storage,
}));

import {
  PluginExecutionApprovals,
  pluginExecutionApprovals,
  usePluginExecutionApprovalBypass,
  usePluginExecutionApprovalQueue,
  usePluginExecutionBypassDisableUnsaved,
  usePluginExecutionDecision,
} from "@/plugins/execution-approval";
import {
  PLUGIN_EXECUTION_APPROVALS_STORAGE_KEY,
  PLUGIN_EXECUTION_BYPASS_STORAGE_KEY,
} from "@/plugins/execution-approval/storage";

const HOST_ID = "settings-host";

async function settleHydration(): Promise<void> {
  await pluginExecutionApprovals.load();
  await waitFor(() => expect(pluginExecutionApprovals.isHydrated()).toBe(true));
}

describe("plugin execution approval settings hooks upstream AC70", () => {
  afterEach(async () => {
    mocks.setRemoveFailure(false);
    await pluginExecutionApprovals.setBypassEnabled(false).catch(() => undefined);
    pluginExecutionApprovals.clearHost(HOST_ID);
    await pluginExecutionApprovals.flushPersistence();
    mocks.values.clear();
  });

  it("shows pending plugins, publishes an allow decision, then publishes a deny decision", async () => {
    await settleHydration();
    const { result } = renderHook(() => ({
      queue: usePluginExecutionApprovalQueue(),
      alpha: usePluginExecutionDecision(HOST_ID, "alpha"),
      beta: usePluginExecutionDecision(HOST_ID, "beta"),
    }));

    act(() => {
      pluginExecutionApprovals.reconcileHostPlugins(HOST_ID, ["alpha", "beta"]);
    });
    await waitFor(() => {
      expect(result.current.queue).toMatchObject({
        pendingCount: 2,
        step: 1,
        totalInBatch: 2,
      });
      expect(result.current.queue.current?.pluginId).toBe("alpha");
    });

    const firstRequest = result.current.queue.current;
    expect(firstRequest?.serverId).toBe(HOST_ID);
    expect(firstRequest?.pluginId).toBe("alpha");
    act(() => {
      pluginExecutionApprovals.answer(firstRequest!.id, "approved");
    });
    await waitFor(() => {
      expect(result.current.alpha).toBe("approved");
      expect(result.current.queue.current?.pluginId).toBe("beta");
      expect(result.current.queue.step).toBe(2);
    });

    const secondRequest = result.current.queue.current;
    expect(secondRequest?.pluginId).toBe("beta");
    act(() => {
      pluginExecutionApprovals.answer(secondRequest!.id, "declined");
    });
    await waitFor(() => {
      expect(result.current.beta).toBe("declined");
      expect(result.current.queue).toEqual({
        current: null,
        pendingCount: 0,
        step: 0,
        totalInBatch: 0,
      });
    });
  });

  it("reconciles the live plugin list and clearHost removes queued and saved host state", async () => {
    await settleHydration();
    const { result } = renderHook(() => ({
      queue: usePluginExecutionApprovalQueue(),
      trusted: usePluginExecutionDecision(HOST_ID, "trusted"),
      removed: usePluginExecutionDecision(HOST_ID, "removed"),
      current: usePluginExecutionDecision(HOST_ID, "current"),
    }));

    act(() => {
      pluginExecutionApprovals.setDecision(HOST_ID, "trusted", "approved");
      pluginExecutionApprovals.reconcileHostPlugins(HOST_ID, ["trusted", "removed"]);
    });
    await waitFor(() => {
      expect(result.current.trusted).toBe("approved");
      expect(result.current.queue.current?.pluginId).toBe("removed");
      expect(result.current.queue.pendingCount).toBe(1);
    });

    act(() => {
      pluginExecutionApprovals.reconcileHostPlugins(HOST_ID, ["trusted", "current"]);
    });
    await waitFor(() => {
      expect(result.current.queue.current?.pluginId).toBe("current");
      expect(result.current.queue.pendingCount).toBe(1);
      expect(result.current.removed).toBeNull();
    });

    act(() => {
      pluginExecutionApprovals.clearHost(HOST_ID);
    });
    await waitFor(() => {
      expect(result.current.queue).toEqual({
        current: null,
        pendingCount: 0,
        step: 0,
        totalInBatch: 0,
      });
      expect(result.current.trusted).toBeNull();
      expect(result.current.current).toBeNull();
    });
    await pluginExecutionApprovals.flushPersistence();
    expect(mocks.values.has(PLUGIN_EXECUTION_APPROVALS_STORAGE_KEY)).toBe(false);
  });

  it("persists bypass settings and restores the persisted decision through a fresh public store", async () => {
    await settleHydration();
    const { result, unmount } = renderHook(() => ({
      bypass: usePluginExecutionApprovalBypass(),
      disableUnsaved: usePluginExecutionBypassDisableUnsaved(),
    }));
    await waitFor(() => {
      expect(result.current.bypass).toBe(false);
      expect(result.current.disableUnsaved).toBe(false);
    });

    await act(async () => {
      await pluginExecutionApprovals.setBypassEnabled(true);
    });
    await waitFor(() => {
      expect(result.current.bypass).toBe(true);
      expect(result.current.disableUnsaved).toBe(false);
    });
    await pluginExecutionApprovals.flushPersistence();
    expect(mocks.values.get(PLUGIN_EXECUTION_BYPASS_STORAGE_KEY)).toBe("true");

    unmount();
    const reloaded = new PluginExecutionApprovals(mocks.storage);
    await reloaded.load();
    expect(reloaded.isBypassEnabled()).toBe(true);
    expect(reloaded.getEffectiveDecision(HOST_ID, "any-plugin")).toBeNull();
  });

  it("keeps bypass disabled after a persistence failure and retries successfully", async () => {
    await settleHydration();
    const { result } = renderHook(() => ({
      bypass: usePluginExecutionApprovalBypass(),
      disableUnsaved: usePluginExecutionBypassDisableUnsaved(),
    }));
    await waitFor(() => expect(result.current.bypass).toBe(false));

    await act(async () => {
      await pluginExecutionApprovals.setBypassEnabled(true);
    });
    await waitFor(() => expect(result.current.bypass).toBe(true));

    mocks.setRemoveFailure(true);
    await expect(pluginExecutionApprovals.setBypassEnabled(false)).rejects.toThrow(
      "offline storage unavailable",
    );
    await waitFor(() => {
      expect(result.current.bypass).toBe(false);
      expect(result.current.disableUnsaved).toBe(true);
    });
    expect(mocks.values.get(PLUGIN_EXECUTION_BYPASS_STORAGE_KEY)).toBe("true");

    mocks.setRemoveFailure(false);
    await act(async () => {
      await pluginExecutionApprovals.setBypassEnabled(false);
    });
    await waitFor(() => {
      expect(result.current.bypass).toBe(false);
      expect(result.current.disableUnsaved).toBe(false);
    });
    expect(mocks.values.has(PLUGIN_EXECUTION_BYPASS_STORAGE_KEY)).toBe(false);
  });
});
