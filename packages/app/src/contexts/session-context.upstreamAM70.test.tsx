/**
 * @vitest-environment jsdom
 */
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type {
  TimelineResponseOutcome,
  ViewedTimelineOwner,
  ViewedTimelineOwnerPorts,
  ViewedTimelineStatus,
} from "@/timeline/viewed-timeline-sync";
import { subscriptionFixture } from "@/runtime/subscription-fixture";
import { useSessionStore } from "@/stores/session-store";

type TimelinePage = Awaited<ReturnType<DaemonClient["fetchAgentTimeline"]>>;
interface TimelineOwnerRecord {
  sync: ViewedTimelineOwner;
  ports: ViewedTimelineOwnerPorts;
}

const runtimeHarness = vi.hoisted(() => {
  const owners = new Map<string, TimelineOwnerRecord>();
  const connections = new Map<string, boolean>();
  const timelineResponses: Array<TimelinePage | Error> = [];

  const makeSync = (): ViewedTimelineOwner => ({
    setActive: vi.fn(),
    setConnected: vi.fn(),
    replaceOpenTabAgentIds: vi.fn(),
    replaceVisibleAgentIds: vi.fn(),
    subscribe: vi.fn(() => () => undefined),
    getAgentTimelineStatus: vi.fn((): ViewedTimelineStatus => "ready"),
    getAgentTimelineError: vi.fn(() => null),
    retryVisibleAgentTimeline: vi.fn(),
    recoverGap: vi.fn(),
    dispose: vi.fn(),
    applyTimelineResponse: vi.fn((): TimelineResponseOutcome => "applied"),
    applyStreamEvent: vi.fn(),
    flushStreamAgent: vi.fn(),
  });

  const hostStore = {
    createViewedTimelineOwner: vi.fn((serverId: string, ports: ViewedTimelineOwnerPorts) => {
      const sync = makeSync();
      owners.set(serverId, { sync, ports });
      return sync;
    }),
    applyAgentTurnLiveness: vi.fn(),
    fetchAgentTimeline: vi.fn(async () => timelinePage()),
    fetchAgentTimelinePage: vi.fn(async () => {
      const response = timelineResponses.shift();
      if (response instanceof Error) throw response;
      return { page: response ?? timelinePage(), outcome: "applied" as const };
    }),
  };

  function timelinePage(): TimelinePage {
    return {
      requestId: "offline-page",
      agentId: "agent-1",
      agent: null,
      direction: "tail",
      projection: "projected",
      epoch: "offline-epoch",
      reset: false,
      staleCursor: false,
      gap: false,
      window: { minSeq: 0, maxSeq: 0, nextSeq: 1 },
      startCursor: null,
      endCursor: null,
      hasOlder: false,
      hasNewer: false,
      entries: [],
      error: null,
    };
  }

  return {
    owners,
    connections,
    timelineResponses,
    hostStore,
    timelinePage,
  };
});

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => runtimeHarness.hostStore,
  useHostRuntimeIsConnected: (serverId: string) => runtimeHarness.connections.get(serverId) ?? true,
}));

vi.mock("@/stores/workspace-layout-store", () => ({
  observeOpenWorkspaceAgentIds: vi.fn(() => () => undefined),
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
  createSetAgentInitializing:
    (
      serverId: string,
      setInitializingAgents: ReturnType<typeof useSessionStore.getState>["setInitializingAgents"],
    ) =>
    (agentId: string, initializing: boolean) => {
      setInitializingAgents(serverId, (previous) => {
        const next = new Map(previous);
        next.set(agentId, initializing);
        return next;
      });
    },
  refreshAgentInitializationTimeout: () => undefined,
}));

import { SessionProvider } from "./session-context";

function createClientHarness(name: string): {
  client: DaemonClient;
  emitEvent(message: SessionOutboundMessage): void;
  releaseCount(): number;
} {
  const client = new DaemonClient({
    url: `ws://${name}.offline/ws`,
    clientId: `${name}-client`,
    reconnect: { enabled: false },
  });
  let eventReceiver: ((message: SessionOutboundMessage) => void) | null = null;
  let releases = 0;
  const eventFeed: ReturnType<DaemonClient["observeEvents"]> = subscriptionFixture(
    Promise.resolve({ requestId: `${name}-events` }),
    (receive) => {
      eventReceiver = receive;
      return () => {
        releases += 1;
        eventReceiver = null;
      };
    },
  );
  const timelineFeed: ReturnType<DaemonClient["observeTimeline"]> = subscriptionFixture(
    Promise.resolve({ requestId: `${name}-timeline`, agentIds: [] }),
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

async function settleEffects(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("session context offline lifecycle", () => {
  afterEach(() => {
    cleanup();
    for (const serverId of ["session-am-east", "session-am-west", "session-am-retry"]) {
      useSessionStore.getState().clearSession(serverId);
    }
    runtimeHarness.owners.clear();
    runtimeHarness.connections.clear();
    runtimeHarness.timelineResponses.length = 0;
    vi.restoreAllMocks();
  });

  it("switches session context without allowing the old client feed to survive", async () => {
    const east = "session-am-east";
    const west = "session-am-west";
    useSessionStore.getState().initializeSession(east, null);
    useSessionStore.getState().initializeSession(west, null);
    const eastClient = createClientHarness("east");
    const westClient = createClientHarness("west");

    const rendered = render(
      <SessionProvider serverId={east} client={eastClient.client}>
        <div>offline</div>
      </SessionProvider>,
    );
    await settleEffects();

    eastClient.emitEvent({
      type: "status",
      payload: {
        status: "server_info",
        serverId: "daemon-east",
        hostname: "east-host",
        version: "1.0.0",
        features: { ownedSubscriptions: true },
      },
    });
    expect(useSessionStore.getState().getSession(east)?.serverInfo?.serverId).toBe("daemon-east");

    rendered.rerender(
      <SessionProvider serverId={west} client={westClient.client}>
        <div>offline</div>
      </SessionProvider>,
    );
    await settleEffects();

    expect(eastClient.releaseCount()).toBe(1);
    expect(runtimeHarness.owners.get(east)?.sync.dispose).toHaveBeenCalledTimes(1);
    expect(useSessionStore.getState().getSession(east)?.viewedTimelineSync).toBeNull();
    expect(useSessionStore.getState().getSession(west)?.viewedTimelineSync).toBe(
      runtimeHarness.owners.get(west)?.sync,
    );

    westClient.emitEvent({
      type: "status",
      payload: {
        status: "server_info",
        serverId: "daemon-west",
        hostname: "west-host",
        version: "2.0.0",
        features: { ownedSubscriptions: true },
      },
    });
    expect(useSessionStore.getState().getSession(west)?.serverInfo?.serverId).toBe("daemon-west");
    expect(useSessionStore.getState().getSession(east)?.serverInfo?.serverId).toBe("daemon-east");

    rendered.unmount();
    expect(westClient.releaseCount()).toBe(1);
    expect(runtimeHarness.owners.get(west)?.sync.dispose).toHaveBeenCalledTimes(1);
  });

  it("starts a timeline load, exposes failure, and starts the retry with a fresh request", async () => {
    const serverId = "session-am-retry";
    useSessionStore.getState().initializeSession(serverId, null);
    const client = createClientHarness("retry");
    runtimeHarness.timelineResponses.push(
      new Error("offline timeline failed"),
      runtimeHarness.timelinePage(),
    );

    render(
      <SessionProvider serverId={serverId} client={client.client}>
        <div>offline</div>
      </SessionProvider>,
    );
    await settleEffects();

    const owner = runtimeHarness.owners.get(serverId);
    if (!owner) throw new Error("session owner was not created");
    const request = {
      direction: "tail" as const,
      limit: 20,
      projection: "projected" as const,
      wholeTurns: true as const,
    };

    const failedLoad = owner.ports.fetchPage("agent-1", request);
    expect(useSessionStore.getState().getSession(serverId)?.initializingAgents.get("agent-1")).toBe(
      true,
    );
    await expect(failedLoad).rejects.toThrow("offline timeline failed");
    expect(useSessionStore.getState().getSession(serverId)?.initializingAgents.get("agent-1")).toBe(
      false,
    );

    const retriedLoad = owner.ports.fetchPage("agent-1", request);
    expect(useSessionStore.getState().getSession(serverId)?.initializingAgents.get("agent-1")).toBe(
      true,
    );
    await expect(retriedLoad).resolves.toEqual({
      hasNewer: false,
      endCursor: null,
      outcome: "applied",
    });
    expect(runtimeHarness.hostStore.fetchAgentTimelinePage).toHaveBeenCalledTimes(2);
  });

  it("clears in-flight initialization on disconnect and disposes the owner on unmount", async () => {
    const serverId = "session-am-retry";
    useSessionStore.getState().initializeSession(serverId, null);
    useSessionStore.getState().setInitializingAgents(serverId, new Map([["agent-1", true]]));
    const client = createClientHarness("disconnect");
    runtimeHarness.connections.set(serverId, true);

    const rendered = render(
      <SessionProvider serverId={serverId} client={client.client}>
        <div>offline</div>
      </SessionProvider>,
    );
    await settleEffects();
    expect(useSessionStore.getState().getSession(serverId)?.initializingAgents.get("agent-1")).toBe(
      true,
    );

    runtimeHarness.connections.set(serverId, false);
    rendered.rerender(
      <SessionProvider serverId={serverId} client={client.client}>
        <div>offline</div>
      </SessionProvider>,
    );
    await settleEffects();
    expect(useSessionStore.getState().getSession(serverId)?.initializingAgents.size).toBe(0);

    rendered.unmount();
    expect(runtimeHarness.owners.get(serverId)?.sync.dispose).toHaveBeenCalledTimes(1);
    expect(client.releaseCount()).toBe(2);
  });
});
