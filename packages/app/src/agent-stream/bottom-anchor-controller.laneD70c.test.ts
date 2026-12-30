import { describe, expect, it } from "vitest";
import {
  __private__,
  deriveBottomAnchorBlockedReason,
  type BottomAnchorMode,
} from "./bottom-anchor-controller";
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

interface ScheduledTask {
  cancelled: boolean;
  remainingFrames: number;
  callback: () => void;
}

function createHarness(
  input: {
    authoritativeReady?: boolean;
    nearBottom?: boolean;
    transportBehavior?: BottomAnchorTransportBehavior;
  } = {},
) {
  const measurement: MeasurementState = {
    containerKey: "scroll-view",
    viewportWidth: 800,
    viewportHeight: 480,
    contentHeight: 1_200,
    offsetY: 720,
    viewportMeasuredForKey: "scroll-view",
    contentMeasuredForKey: "scroll-view",
  };
  let authoritativeReady = input.authoritativeReady ?? true;
  let nearBottom = input.nearBottom ?? true;
  let sequence = 0;
  const tasks = new Map<number, ScheduledTask>();
  const scrollAttempts: boolean[] = [];
  const modeChanges: BottomAnchorMode[] = [];
  const driver = __private__.createBottomAnchorControllerDriver({
    getAgentId: () => "agent-1",
    getIsAuthoritativeHistoryReady: () => authoritativeReady,
    getRenderStrategy: () => "forward-stream",
    getTransportBehavior: () =>
      input.transportBehavior ?? {
        verificationDelayFrames: 0,
        verificationRetryMode: "rescroll",
      },
    getMeasurementState: () => measurement,
    isNearBottom: () => nearBottom,
    scrollToBottom: (animated) => {
      scrollAttempts.push(animated);
      nearBottom = true;
      measurement.offsetY = measurement.contentHeight - measurement.viewportHeight;
    },
    onModeChange: (mode) => modeChanges.push(mode),
    scheduleFrame: ({ callback, delayFrames = 0 }) => {
      const id = ++sequence;
      tasks.set(id, { cancelled: false, remainingFrames: delayFrames, callback });
      return id;
    },
    cancelFrame: (handle) => {
      if (typeof handle === "number") {
        const task = tasks.get(handle);
        if (task) task.cancelled = true;
      }
    },
  });

  const flushFrame = () => {
    const due: Array<() => void> = [];
    for (const [id, task] of tasks) {
      if (task.cancelled) {
        tasks.delete(id);
      } else if (task.remainingFrames > 0) {
        task.remainingFrames -= 1;
      } else {
        tasks.delete(id);
        due.push(task.callback);
      }
    }
    for (const callback of due) callback();
  };

  const flushAll = (limit = 20) => {
    for (let index = 0; index < limit && tasks.size > 0; index += 1) flushFrame();
  };

  return {
    driver,
    measurement,
    modeChanges,
    scrollAttempts,
    flushFrame,
    flushAll,
    setAuthoritativeReady(value: boolean) {
      authoritativeReady = value;
    },
    setNearBottom(value: boolean) {
      nearBottom = value;
    },
  };
}

describe("bottom anchor lane D workflows", () => {
  it("detaches a blocked route after intentional scroll-away and resticks for a later local action", () => {
    const harness = createHarness({ authoritativeReady: false, nearBottom: true });
    harness.driver.applyRouteRequest({
      agentId: "agent-1",
      reason: "initial-entry",
      requestKey: "route:agent-1:initial",
    });
    harness.flushAll();
    expect(harness.driver.getSnapshot()).toMatchObject({
      mode: "sticky-bottom",
      blockedReason: "waiting_for_history_readiness",
      pendingRequest: { reason: "initial-entry" },
    });

    harness.setNearBottom(false);
    harness.driver.handleScrollNearBottomChange({ nextIsNearBottom: false, scrollDelta: -80 });
    expect(harness.driver.getSnapshot()).toMatchObject({
      mode: "sticky-bottom",
      pendingRequest: { reason: "initial-entry" },
      blockedReason: "waiting_for_history_readiness",
    });

    harness.driver.detachByUser();
    expect(harness.driver.getSnapshot()).toEqual({
      mode: "detached",
      pendingRequest: null,
      pendingVerification: null,
      blockedReason: null,
    });
    expect(harness.modeChanges).toEqual(["detached"]);

    harness.setAuthoritativeReady(true);
    harness.driver.notifyAuthoritativeHistoryMaybeChanged();
    harness.flushAll();
    expect(harness.scrollAttempts).toEqual([]);

    harness.driver.requestLocalAnchor({ reason: "message-sent", agentId: "agent-1" });
    harness.flushAll();
    expect(harness.modeChanges).toEqual(["detached", "sticky-bottom"]);
    expect(harness.scrollAttempts).toEqual([false]);
    expect(harness.driver.getSnapshot()).toEqual({
      mode: "sticky-bottom",
      pendingRequest: null,
      pendingVerification: null,
      blockedReason: null,
    });
  });

  it("cancels pending frames on destroy and never scrolls after cleanup", () => {
    const harness = createHarness({ nearBottom: false });
    harness.driver.requestLocalAnchor({ reason: "jump-to-bottom", agentId: "agent-1" });
    expect(harness.driver.getSnapshot().pendingRequest).toMatchObject({ reason: "jump-to-bottom" });
    harness.driver.destroy();
    harness.flushAll();
    expect(harness.scrollAttempts).toEqual([]);
    expect(harness.driver.getSnapshot()).toEqual({
      mode: "sticky-bottom",
      pendingRequest: {
        id: 1,
        agentId: "agent-1",
        reason: "jump-to-bottom",
        requestKey: "agent-1:jump-to-bottom:1",
      },
      pendingVerification: null,
      blockedReason: null,
    });
  });

  it("keeps route requests blocked by stale measurements until the current container is measurable", () => {
    const harness = createHarness();
    harness.measurement.viewportMeasuredForKey = "old-container";
    harness.driver.applyRouteRequest({
      agentId: "agent-1",
      reason: "resume",
      requestKey: "route:agent-1:resume",
    });
    harness.flushAll();
    expect(harness.driver.getSnapshot().blockedReason).toBe("waiting_for_measurable_viewport");

    harness.measurement.viewportMeasuredForKey = "scroll-view";
    harness.measurement.contentMeasuredForKey = "old-container";
    harness.driver.handleViewportMetricsChange({
      previousViewportWidth: 800,
      viewportWidth: 800,
      previousViewportHeight: 480,
      viewportHeight: 480,
    });
    harness.flushAll();
    expect(harness.driver.getSnapshot().blockedReason).toBe("waiting_for_measurable_content");

    harness.measurement.contentMeasuredForKey = "scroll-view";
    harness.driver.handleContentSizeChange();
    harness.flushAll();
    expect(harness.scrollAttempts).toEqual([false]);
    expect(harness.driver.getSnapshot().blockedReason).toBeNull();
  });

  it("classifies blocked verification and retry policy without collapsing error states", () => {
    const measurement: MeasurementState = {
      containerKey: "scroll-view",
      viewportWidth: 800,
      viewportHeight: 0,
      contentHeight: 0,
      offsetY: 0,
      viewportMeasuredForKey: null,
      contentMeasuredForKey: null,
    };
    expect(
      deriveBottomAnchorBlockedReason({
        pendingRequest: {
          id: 1,
          agentId: "agent-1",
          reason: "resume",
          requestKey: "resume-1",
        },
        isAuthoritativeHistoryReady: true,
        measurementState: measurement,
        pendingVerificationRequestId: null,
      }),
    ).toBe("waiting_for_measurable_viewport");
    expect(
      __private__.deriveRetryDisposition({
        mode: "detached",
        retries: 0,
        verificationRetryMode: "rescroll",
      }),
    ).toBe("fail");
    expect(
      __private__.deriveRetryDisposition({
        mode: "sticky-bottom",
        retries: 3,
        verificationRetryMode: "recheck",
      }),
    ).toBe("fail");
    expect(
      __private__.deriveRetryDisposition({
        mode: "sticky-bottom",
        retries: 1,
        verificationRetryMode: "recheck",
      }),
    ).toBe("retry-verify");
  });
});
