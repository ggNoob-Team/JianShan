/**
 * @vitest-environment jsdom
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { subscriptionFixture } from "@/runtime/subscription-fixture";
import { useSessionStore } from "@/stores/session-store";

const runtimeHarness = vi.hoisted(() => {
  const sync = {
    setActive: vi.fn(),
    setConnected: vi.fn(),
    replaceOpenTabAgentIds: vi.fn(),
    dispose: vi.fn(),
    replaceVisibleAgentIds: vi.fn(),
    subscribe: vi.fn(() => () => undefined),
    getAgentTimelineStatus: vi.fn(() => "ready"),
    getAgentTimelineError: vi.fn(() => null),
    retryVisibleAgentTimeline: vi.fn(),
    recoverGap: vi.fn(),
    enqueueStreamEvent: vi.fn(),
    flushStreamAgent: vi.fn(),
    applyTimelineResponse: vi.fn(),
  };
  return {
    sync,
    hostStore: {
      createViewedTimelineOwner: vi.fn(() => sync),
      applyAgentTurnLiveness: vi.fn(),
      fetchAgentTimeline: vi.fn(async () => ({ hasNewer: false, endCursor: null })),
    },
  };
});

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => runtimeHarness.hostStore,
  useHostRuntimeIsConnected: () => true,
}));

vi.mock("@/stores/workspace-layout-store", () => ({
  observeOpenWorkspaceAgentIds: (_serverId: string, listener: (agentIds: string[]) => void) => {
    listener(["agent-1"]);
    return () => undefined;
  },
}));

vi.mock("@/hooks/use-client-activity", () => ({ useClientActivity: () => undefined }));
vi.mock("@/hooks/use-app-visible", () => ({ useAppVisible: () => true }));
vi.mock("@/push-notifications", () => ({ startPushNotifications: () => () => undefined }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({}) }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => undefined },
}));
vi.mock("@/contexts/voice-context", () => ({
  useVoiceAudioEngineOptional: () => null,
  useVoiceRuntimeOptional: () => null,
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: vi.fn() }) }));
vi.mock("@/utils/app-visibility", () => ({
  getIsAppActivelyVisible: () => true,
  getIsAppVisible: () => true,
}));
vi.mock("@/utils/os-notifications", () => ({ sendOsNotification: async () => undefined }));
vi.mock("@/subagents/provider-store", () => ({
  resyncProviderSubagents: async () => undefined,
  useProviderSubagentStore: { getState: () => ({ applyUpdate: vi.fn() }) },
}));
vi.mock("@/git/checkout-status-cache", () => ({
  applyCheckoutStatusUpdateFromEvent: () => undefined,
}));
vi.mock("@/hooks/use-agent-initialization", () => ({
  createSetAgentInitializing: () => () => undefined,
  refreshAgentInitializationTimeout: () => undefined,
}));

import { SessionProvider } from "./session-context";

function createClientHarness(): {
  client: DaemonClient;
  emitEvent(message: SessionOutboundMessage): void;
  releaseCount(): number;
} {
  const client = new DaemonClient({
    url: "ws://session-context.lane-i/ws",
    clientId: "session-context-client-i",
    reconnect: { enabled: false },
  });
  let eventReceiver: ((message: SessionOutboundMessage) => void) | null = null;
  let releases = 0;
  const eventFeed: ReturnType<DaemonClient["observeEvents"]> = subscriptionFixture(
    Promise.resolve({ requestId: "events-lane" }),
    (receive) => {
      eventReceiver = receive;
      return () => {
        releases += 1;
        eventReceiver = null;
      };
    },
  );
  const timelineFeed: ReturnType<DaemonClient["observeTimeline"]> = subscriptionFixture(
    Promise.resolve({ requestId: "timeline-lane", agentIds: [] }),
    () => () => undefined,
  );
  vi.spyOn(client, "observeEvents").mockReturnValue(eventFeed);
  vi.spyOn(client, "observeTimeline").mockReturnValue(timelineFeed);
  return {
    client,
    emitEvent(message) {
      eventReceiver?.(message);
    },
    releaseCount: () => releases,
  };
}

describe("session context lane D70i lifecycle", () => {
  afterEach(() => {
    cleanup();
    useSessionStore.getState().clearSession("session-context-lane-i");
    vi.restoreAllMocks();
  });

  it("routes permission and server-info events into the real session store and releases feeds on unmount", async () => {
    const serverId = "session-context-lane-i";
    useSessionStore.getState().initializeSession(serverId, null);
    const harness = createClientHarness();
    const rendered = render(
      <SessionProvider serverId={serverId} client={harness.client}>
        <div data-testid="mounted">mounted</div>
      </SessionProvider>,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    harness.emitEvent({
      type: "agent_permission_request",
      payload: {
        agentId: "agent-1",
        request: {
          id: "permission-1",
          provider: "codex",
          name: "shell",
          kind: "tool",
        },
      },
    });
    expect(useSessionStore.getState().getSession(serverId)?.pendingPermissions.size).toBe(1);

    harness.emitEvent({
      type: "agent_permission_resolved",
      payload: {
        agentId: "agent-1",
        requestId: "permission-1",
        resolution: { behavior: "deny" },
      },
    });
    expect(useSessionStore.getState().getSession(serverId)?.pendingPermissions.size).toBe(0);

    harness.emitEvent({
      type: "status",
      payload: {
        status: "server_info",
        serverId: "daemon-context",
        hostname: "context-host",
        version: "1.2.3",
        features: { ownedSubscriptions: true },
      },
    });
    expect(useSessionStore.getState().getSession(serverId)?.serverInfo).toEqual({
      serverId: "daemon-context",
      hostname: "context-host",
      version: "1.2.3",
      features: { ownedSubscriptions: true },
    });
    expect(useSessionStore.getState().getSession(serverId)?.viewedTimelineSync).toBe(
      runtimeHarness.sync,
    );

    rendered.unmount();
    expect(runtimeHarness.sync.dispose).toHaveBeenCalledTimes(1);
    expect(harness.releaseCount()).toBe(1);
    expect(useSessionStore.getState().getSession(serverId)?.viewedTimelineSync).toBeNull();
  });
});
