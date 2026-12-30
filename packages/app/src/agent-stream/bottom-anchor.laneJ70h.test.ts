import { describe, expect, it } from "vitest";
import { __private__, type BottomAnchorMode } from "./bottom-anchor-controller";
import type { BottomAnchorTransportBehavior } from "./strategy";

interface MeasurementState {
  containerKey: string;
  viewportWidth: number;
  viewportHeight: number;
  contentHeight: number;
  offsetY: number;
  viewportMeasuredForKey: string | null;
  contentMeasuredForKey: string | null;
}

function scheduler() {
  let nextId = 0;
  const tasks = new Map<number, { remaining: number; callback: () => void; cancelled: boolean }>();
  return {
    schedule({ callback, delayFrames = 0 }: { callback: () => void; delayFrames?: number }) {
      const id = ++nextId;
      tasks.set(id, { remaining: delayFrames, callback, cancelled: false });
      return id;
    },
    cancel(handle: unknown) {
      const task = tasks.get(handle as number);
      if (task) task.cancelled = true;
    },
    flushAll() {
      for (let frame = 0; frame < 20 && tasks.size > 0; frame += 1) {
        const due: Array<() => void> = [];
        for (const [id, task] of tasks) {
          if (task.cancelled) {
            tasks.delete(id);
          } else if (task.remaining > 0) {
            task.remaining -= 1;
          } else {
            tasks.delete(id);
            due.push(task.callback);
          }
        }
        for (const callback of due) callback();
      }
    },
  };
}

function harness(
  options: {
    ready?: boolean;
    nearBottom?: boolean;
    transport?: BottomAnchorTransportBehavior;
  } = {},
) {
  const context = {
    agentId: "agent-1",
    ready: options.ready ?? true,
    nearBottom: options.nearBottom ?? true,
    measurement: {
      containerKey: "scroll-view",
      viewportWidth: 800,
      viewportHeight: 480,
      contentHeight: 1200,
      offsetY: 720,
      viewportMeasuredForKey: "scroll-view",
      contentMeasuredForKey: "scroll-view",
    } satisfies MeasurementState,
    transport: options.transport ?? {
      verificationDelayFrames: 0,
      verificationRetryMode: "rescroll",
    },
  };
  const frames = scheduler();
  const scrolls: boolean[] = [];
  const modes: BottomAnchorMode[] = [];
  const driver = __private__.createBottomAnchorControllerDriver({
    getAgentId: () => context.agentId,
    getIsAuthoritativeHistoryReady: () => context.ready,
    getRenderStrategy: () => "native",
    getTransportBehavior: () => context.transport,
    getMeasurementState: () => context.measurement,
    isNearBottom: () => context.nearBottom,
    scrollToBottom: (animated) => {
      scrolls.push(animated);
      context.nearBottom = true;
      context.measurement.offsetY =
        context.measurement.contentHeight - context.measurement.viewportHeight;
    },
    onModeChange: (mode) => modes.push(mode),
    scheduleFrame: (params) => frames.schedule(params),
    cancelFrame: (handle) => frames.cancel(handle),
  });
  return { context, driver, frames, scrolls, modes };
}

describe("bottom anchor lane J state chains", () => {
  it("holds a route request until history and measurements are ready, then anchors once", () => {
    const state = harness({ ready: false });
    state.driver.applyRouteRequest({
      reason: "initial-entry",
      agentId: "agent-1",
      requestKey: "initial:agent-1",
    });
    state.frames.flushAll();
    expect(state.scrolls).toEqual([]);
    expect(state.driver.getSnapshot()).toMatchObject({
      mode: "sticky-bottom",
      blockedReason: "waiting_for_history_readiness",
      pendingRequest: { requestKey: "initial:agent-1" },
    });

    state.context.ready = true;
    state.driver.notifyAuthoritativeHistoryMaybeChanged();
    state.driver.reevaluate();
    state.frames.flushAll();

    expect(state.scrolls).toEqual([false]);
    expect(state.driver.getSnapshot()).toEqual({
      mode: "sticky-bottom",
      pendingRequest: null,
      pendingVerification: null,
      blockedReason: null,
    });
  });

  it("detaches after a real user scroll-away and ignores sticky maintenance until a new local jump", () => {
    const state = harness();
    state.driver.detachByUser();
    state.context.nearBottom = false;
    state.driver.handleContentSizeChange();
    state.driver.handleViewportMetricsChange({
      previousViewportWidth: 800,
      viewportWidth: 640,
      previousViewportHeight: 480,
      viewportHeight: 420,
    });
    state.frames.flushAll();
    expect(state.driver.getSnapshot().mode).toBe("detached");
    expect(state.scrolls).toEqual([]);

    state.driver.requestLocalAnchor({ reason: "jump-to-bottom", agentId: "agent-1" });
    state.frames.flushAll();
    expect(state.scrolls).toEqual([true]);
    expect(state.driver.getSnapshot().mode).toBe("sticky-bottom");
  });

  it("rechecks a post-layout verification without losing the sticky mode", () => {
    const state = harness({
      nearBottom: false,
      transport: { verificationDelayFrames: 1, verificationRetryMode: "recheck" },
    });
    state.driver.requestLocalAnchor({ reason: "jump-to-bottom", agentId: "agent-1" });
    state.frames.flushAll();
    expect(state.scrolls).toEqual([true]);

    state.driver.prepareForStickyViewportChange();
    expect(state.driver.getSnapshot().pendingVerification).toBeNull();

    state.frames.flushAll();
    expect(state.driver.getSnapshot()).toMatchObject({
      mode: "sticky-bottom",
      pendingRequest: null,
      pendingVerification: null,
      blockedReason: null,
    });
    expect(state.scrolls).toEqual([true]);
  });
});
