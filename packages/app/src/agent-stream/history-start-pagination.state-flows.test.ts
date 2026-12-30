import { describe, expect, it, vi } from "vitest";
import {
  createHistoryStartPagination,
  type HistoryStartPaginationInput,
} from "./history-start-pagination";

function harness() {
  let geometry: HistoryStartPaginationInput = {
    distanceFromHistoryStart: 0,
    isUnderfilled: true,
    hasOlderHistory: true,
    isLoadingOlderHistory: false,
    isReady: true,
    progressKey: "page-1",
    remoteProgressKey: "remote-1",
  };
  const requests: Array<(applied: boolean) => void> = [];
  const states: Array<{ status: string; visible: boolean }> = [];
  const pagination = createHistoryStartPagination({
    initiallyVisible: false,
    read: () => geometry,
    load: () => new Promise<boolean>((resolve) => requests.push(resolve)),
    changed: (state) => states.push(state),
    scheduleSettle: () => undefined,
  });
  return {
    pagination,
    requests,
    states,
    set(patch: Partial<HistoryStartPaginationInput>) {
      geometry = { ...geometry, ...patch };
      pagination.update();
    },
  };
}

describe("history start pagination current state flows", () => {
  it("loads a page, settles it, and reveals when the committed geometry is underfilled", async () => {
    const state = harness();
    state.pagination.update();
    expect(state.requests).toHaveLength(1);
    state.requests[0]?.(true);
    await Promise.resolve();
    expect(state.pagination.state.status).toBe("loading");
    state.set({ progressKey: "page-2", isUnderfilled: false });
    expect(state.pagination.state.status).toBe("settling");
    expect(state.pagination.settle()).toBe("done");
    expect(state.pagination.state).toEqual({ status: "dormant", visible: true });
    expect(state.states.map((entry) => entry.status)).toContain("loading");
    state.pagination.dispose();
  });

  it("does not re-enter while loading and latches after the committed page exhausts history", async () => {
    const state = harness();
    state.pagination.update();
    expect(state.requests).toHaveLength(1);

    state.pagination.update();
    state.set({ isLoadingOlderHistory: true });
    state.pagination.update();
    expect(state.requests).toHaveLength(1);

    state.requests[0]?.(true);
    await Promise.resolve();
    state.set({ progressKey: "page-2", hasOlderHistory: false, isLoadingOlderHistory: false });
    expect(state.pagination.state.status).toBe("settling");
    expect(state.pagination.settle()).toBe("done");
    expect(state.pagination.state).toEqual({ status: "dormant", visible: true });
    expect(state.requests).toHaveLength(1);
    state.pagination.dispose();
  });

  it("fails a stalled request and permits a later rearm", async () => {
    vi.useFakeTimers();
    const state = harness();
    state.pagination.update();
    vi.advanceTimersByTime(15_000);
    expect(state.pagination.state).toEqual({ status: "failed", visible: true });
    state.set({ progressKey: "page-2" });
    state.pagination.rearm();
    expect(state.requests).toHaveLength(2);
    state.requests[1]?.(false);
    await Promise.resolve();
    expect(state.pagination.state.status).toBe("failed");
    state.pagination.dispose();
    vi.useRealTimers();
  });
});
