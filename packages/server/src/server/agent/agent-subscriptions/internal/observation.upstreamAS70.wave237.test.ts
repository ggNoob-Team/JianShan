import { describe, expect, test, vi } from "vitest";

import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { createStub } from "../../../test-utils/class-mocks.js";
import type { AgentManager } from "../../agent-manager.js";
import type { AgentStorage } from "../../agent-storage.js";
import type { SubscriptionMessages } from "../index.js";
import { createSubscriptionObservation } from "./observation.js";

function createObservationHarness() {
  let inFlightRun = false;
  let backgroundWork = 0;
  let pendingWakeup = false;
  let pendingPermissions = false;
  let pendingMessage = false;
  let notificationOnly = false;
  const unsubscribe = vi.fn();
  const manager = createStub<AgentManager>({
    hasInFlightRun: () => inFlightRun,
    isRunTriggeredOnlyByNotificationFrom: () => notificationOnly,
    getAgentBackgroundWorkSummary: () => ({ runningCount: backgroundWork }),
    hasPendingWakeup: () => pendingWakeup,
    hasPendingPermissions: () => pendingPermissions,
    wasTurnTriggeredOnlyByNotificationFrom: () => notificationOnly,
    subscribe: () => unsubscribe,
  });
  const observation = createSubscriptionObservation({
    agentManager: manager,
    agentStorage: createStub<AgentStorage>({}),
    waitForResume: async () => {},
    messages: () => createStub<SubscriptionMessages>({ hasPending: () => pendingMessage }),
    hosts: () => createStub({}),
    serverId: "wave237-server",
    logger: createTestLogger(),
  });
  return {
    observation,
    set state(next: {
      inFlightRun?: boolean;
      backgroundWork?: number;
      pendingWakeup?: boolean;
      pendingPermissions?: boolean;
      pendingMessage?: boolean;
      notificationOnly?: boolean;
    }) {
      inFlightRun = next.inFlightRun ?? false;
      backgroundWork = next.backgroundWork ?? 0;
      pendingWakeup = next.pendingWakeup ?? false;
      pendingPermissions = next.pendingPermissions ?? false;
      pendingMessage = next.pendingMessage ?? false;
      notificationOnly = next.notificationOnly ?? false;
    },
    unsubscribe,
  };
}

describe("subscription observation local state boundaries", () => {
  test("reports each active source and returns idle when every source clears", () => {
    const harness = createObservationHarness();
    const cases = [
      { state: { inFlightRun: true }, excluded: undefined, expected: true },
      { state: { backgroundWork: 2 }, excluded: undefined, expected: true },
      { state: { pendingWakeup: true }, excluded: undefined, expected: true },
      { state: { pendingPermissions: true }, excluded: undefined, expected: true },
      { state: { pendingMessage: true }, excluded: undefined, expected: true },
      { state: {}, excluded: undefined, expected: false },
    ];

    for (const entry of cases) {
      harness.state = entry.state;
      expect(
        harness.observation.hasLocalRootWork("agent-1", entry.excluded),
        JSON.stringify(entry.state),
      ).toBe(entry.expected);
    }
  });

  test("does not count a notification-only run, but counts it once another source remains", () => {
    const harness = createObservationHarness();
    harness.state = { inFlightRun: true, notificationOnly: true };
    expect(harness.observation.hasLocalRootWork("agent-1", new Set(["notification-1"]))).toBe(
      false,
    );
    expect(harness.observation.hasLocalRootWork("agent-1", undefined)).toBe(true);

    harness.state = { inFlightRun: true, notificationOnly: true, pendingWakeup: true };
    expect(harness.observation.hasLocalRootWork("agent-1", new Set(["notification-1"]))).toBe(true);
  });

  test("releases the manager observation subscription exactly once", () => {
    const harness = createObservationHarness();
    const listener = vi.fn();
    const subscribeLocalActivity = harness.observation.subscribeLocalActivity;
    expect(subscribeLocalActivity).toEqual(expect.any(Function));
    if (!subscribeLocalActivity) throw new Error("subscribeLocalActivity is unavailable");
    const release = subscribeLocalActivity(listener);

    expect(harness.unsubscribe).not.toHaveBeenCalled();
    release();
    release();
    expect(harness.unsubscribe).toHaveBeenCalledTimes(2);
  });
});
