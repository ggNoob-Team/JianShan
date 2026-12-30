import { describe, expect, it } from "vitest";
import {
  countedBackgroundWork,
  deriveAgentStateBucket,
  getAgentStatusPriority,
  getAgentWaitingOn,
  getWorkspaceStateBucketPriority,
  isAgentBusy,
  isAgentTurnRunning,
} from "./agent-state-bucket.js";

describe("agent state bucket public aggregation contract", () => {
  it("uses the daemon's split running count while retaining the legacy count fallback", () => {
    expect(countedBackgroundWork()).toBe(0);
    expect(countedBackgroundWork(null)).toBe(0);
    expect(countedBackgroundWork({ count: 4 })).toBe(4);
    expect(countedBackgroundWork({ count: 4, runningCount: 0 })).toBe(0);
    expect(countedBackgroundWork({ count: 4, runningCount: 2 })).toBe(2);
    expect(getAgentWaitingOn({ waitingOn: 0, backgroundWork: { count: 4 } })).toBe(0);
    expect(getAgentWaitingOn({ waitingOn: null, backgroundWork: { count: 4 } })).toBe(4);
    expect(getAgentWaitingOn({ waitingOn: 3, backgroundWork: { count: 4, runningCount: 1 } })).toBe(
      3,
    );
  });

  it("keeps turn activity separate from awaited background work", () => {
    expect(isAgentTurnRunning({ status: "running" })).toBe(true);
    expect(isAgentTurnRunning({ status: "idle" })).toBe(false);
    expect(isAgentBusy({ status: "idle", waitingOn: 2 })).toBe(true);
    expect(isAgentBusy({ status: "idle", waitingOn: 0, backgroundWork: { count: 2 } })).toBe(false);
    expect(deriveAgentStateBucket({ status: "idle", waitingOn: 2 })).toBe("waiting");
    expect(deriveAgentStateBucket({ status: "running", waitingOn: 2 })).toBe("running");
  });

  it("applies attention precedence before activity and exact workspace priority ordering", () => {
    expect(
      deriveAgentStateBucket({
        status: "running",
        pendingPermissionCount: 1,
        requiresAttention: true,
        attentionReason: "error",
      }),
    ).toBe("needs_input");
    expect(
      deriveAgentStateBucket({
        status: "running",
        pendingPermissionCount: 0,
        requiresAttention: true,
        attentionReason: "error",
      }),
    ).toBe("failed");
    expect(
      deriveAgentStateBucket({
        status: "idle",
        requiresAttention: true,
        attentionReason: "finished",
      }),
    ).toBe("attention");

    const priorities = [
      "needs_input",
      "failed",
      "running",
      "waiting",
      "attention",
      "done",
    ] as const;
    expect(priorities.map(getWorkspaceStateBucketPriority)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(getAgentStatusPriority({ status: "idle", waitingOn: 1 })).toBe(2);
    expect(getAgentStatusPriority({ status: "initializing" })).toBe(3);
    expect(getAgentStatusPriority({ status: "idle" })).toBe(4);
  });
});
