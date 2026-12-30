import { afterEach, describe, expect, it } from "vitest";
import { DaemonClient, type ConnectionState } from "@getpaseo/client/internal/daemon-client";
import { defaultHostAppearance } from "@/hosts/appearance";
import type { HostConnection, HostProfile } from "@/types/host-connection";
import {
  HostRuntimeController,
  isHostRuntimeConnected,
  isHostRuntimeDirectoryLoading,
  type HostRuntimeControllerDeps,
  type HostRuntimeSnapshot,
} from "./host-runtime";

class BoundaryClient extends DaemonClient {
  constructor() {
    super({
      url: "ws://offline-boundary.test/ws",
      clientId: "lane-n-client",
      reconnect: { enabled: false },
    });
  }

  private state: ConnectionState = { status: "idle" };
  private readonly listeners = new Set<(state: ConnectionState) => void>();
  readonly ensureConnectedOptions: Array<{ verify?: boolean } | undefined> = [];
  readonly reconnectEnabled: boolean[] = [];
  connectCalls = 0;
  closeCalls = 0;
  latencyMs = 17;

  get lastError(): string | null {
    return this.state.status === "disconnected" ? (this.state.reason ?? null) : null;
  }

  get authFailureReason(): "password_required" | "incorrect_password" | null {
    return null;
  }

  getConnectionState(): ConnectionState {
    return this.state;
  }

  getLastLivenessRttMs(): number | null {
    return this.state.status === "connected" ? this.latencyMs : null;
  }

  async connect(): Promise<void> {
    this.connectCalls += 1;
    this.setConnectionState({ status: "connected" });
  }

  async close(): Promise<void> {
    this.closeCalls += 1;
    this.setConnectionState({ status: "disconnected", reason: "client_closed" });
  }

  setReconnectEnabled(enabled: boolean): void {
    this.reconnectEnabled.push(enabled);
  }

  ensureConnected(options?: { verify?: boolean }): void {
    this.ensureConnectedOptions.push(options);
    if (this.state.status !== "connected") {
      this.setConnectionState({ status: "connected" });
    }
  }

  setConnectionState(state: ConnectionState): void {
    this.state = state;
    for (const listener of this.listeners) {
      listener(state);
    }
  }

  subscribeConnectionStatus(listener: (state: ConnectionState) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  async measureLatency(): Promise<number> {
    if (this.state.status !== "connected") {
      throw new Error("offline client cannot measure latency");
    }
    return this.latencyMs;
  }
}

function directConnection(id = "direct:primary"): HostConnection {
  return { id, type: "directTcp", endpoint: "127.0.0.1:6767" };
}

function host(connections: HostConnection[] = [directConnection()]): HostProfile {
  return {
    serverId: "server-lane-n",
    label: "Lane N host",
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections,
    preferredConnectionId: connections[0]?.id ?? null,
    createdAt: "2026-12-28T00:00:00.000Z",
    updatedAt: "2026-12-28T00:00:00.000Z",
  };
}

interface Fixture {
  controller: HostRuntimeController;
  client: BoundaryClient;
  mountEvents: string[];
  deps: HostRuntimeControllerDeps;
}

function fixture(profile = host()): Fixture {
  const client = new BoundaryClient();
  const mountEvents: string[] = [];
  const deps: HostRuntimeControllerDeps = {
    createClient: () => new BoundaryClient(),
    connectToDaemon: async ({ host: target }) => {
      await client.connect();
      return { client, serverId: target.serverId, hostname: target.label };
    },
    getClientId: async () => "lane-n-client",
    mountClientHandlers: ({ connection }) => {
      mountEvents.push(`mount:${connection.id}`);
      return () => mountEvents.push(`unmount:${connection.id}`);
    },
  };
  return {
    controller: new HostRuntimeController({ host: profile, deps }),
    client,
    mountEvents,
    deps,
  };
}

const controllers: HostRuntimeController[] = [];

afterEach(async () => {
  for (const controller of controllers.splice(0).toReversed()) {
    await controller.stop();
  }
});

describe("host runtime controller boundary flows", () => {
  it("starts through an injected transport, publishes online state, and forwards ensureConnected", async () => {
    const testFixture = fixture();
    controllers.push(testFixture.controller);
    const notifications: HostRuntimeSnapshot[] = [];
    const unsubscribe = testFixture.controller.subscribe(() => {
      notifications.push(testFixture.controller.getSnapshot());
    });

    await testFixture.controller.start({ autoProbe: false });
    testFixture.controller.ensureConnected({ verify: true });

    expect(testFixture.controller.getSnapshot()).toMatchObject({
      serverId: "server-lane-n",
      activeConnectionId: "direct:primary",
      connectionStatus: "online",
      client: testFixture.client,
      clientGeneration: 1,
      connectionEpoch: 1,
    });
    expect(testFixture.client.connectCalls).toBe(1);
    expect(testFixture.client.reconnectEnabled).toEqual([true]);
    expect(testFixture.client.ensureConnectedOptions).toEqual([{ verify: true }]);
    expect(testFixture.mountEvents).toEqual(["mount:direct:primary"]);
    expect(notifications.length).toBeGreaterThan(0);
    unsubscribe();
  });

  it("tracks directory loading, ready, error, and idle transitions", async () => {
    const testFixture = fixture();
    controllers.push(testFixture.controller);
    await testFixture.controller.start({ autoProbe: false });

    testFixture.controller.markAgentDirectorySyncLoading();
    expect(testFixture.controller.getSnapshot()).toMatchObject({
      agentDirectoryStatus: "initial_loading",
      agentDirectoryError: null,
    });
    expect(isHostRuntimeDirectoryLoading(testFixture.controller.getSnapshot())).toBe(true);

    testFixture.controller.markAgentDirectorySyncReady();
    expect(testFixture.controller.getSnapshot()).toMatchObject({
      agentDirectoryStatus: "ready",
      hasEverLoadedAgentDirectory: true,
    });
    expect(isHostRuntimeDirectoryLoading(testFixture.controller.getSnapshot())).toBe(false);

    testFixture.controller.markAgentDirectorySyncError("directory unavailable");
    expect(testFixture.controller.getSnapshot()).toMatchObject({
      agentDirectoryStatus: "error_after_ready",
      agentDirectoryError: "directory unavailable",
      hasEverLoadedAgentDirectory: true,
    });
    expect(isHostRuntimeConnected(testFixture.controller.getSnapshot())).toBe(true);

    testFixture.controller.markAgentDirectorySyncIdle();
    expect(testFixture.controller.getSnapshot()).toMatchObject({
      agentDirectoryStatus: "ready",
      agentDirectoryError: null,
    });
  });

  it("moves to error on a transport disconnect and reconnects through the same subscription", async () => {
    const testFixture = fixture();
    controllers.push(testFixture.controller);
    await testFixture.controller.start({ autoProbe: false });

    testFixture.client.setConnectionState({ status: "disconnected", reason: "socket_lost" });
    expect(testFixture.controller.getSnapshot()).toMatchObject({
      connectionStatus: "error",
      lastError: "socket_lost",
      client: testFixture.client,
    });
    expect(isHostRuntimeConnected(testFixture.controller.getSnapshot())).toBe(false);

    testFixture.client.setConnectionState({ status: "connected" });
    expect(testFixture.controller.getSnapshot()).toMatchObject({
      connectionStatus: "online",
      lastError: null,
      client: testFixture.client,
      connectionEpoch: 2,
    });
  });

  it("cleans up transport status and mounted handlers when stopped", async () => {
    const testFixture = fixture();
    controllers.push(testFixture.controller);
    await testFixture.controller.start({ autoProbe: false });

    await testFixture.controller.stop();
    expect(testFixture.client.closeCalls).toBe(1);
    expect(testFixture.mountEvents).toEqual(["mount:direct:primary", "unmount:direct:primary"]);
    expect(testFixture.controller.getSnapshot()).toMatchObject({
      connectionStatus: "offline",
      activeConnectionId: null,
      client: null,
    });

    testFixture.client.setConnectionState({ status: "connected" });
    expect(testFixture.controller.getSnapshot().connectionStatus).toBe("offline");
  });

  it("reports no connections without calling the injected transport", async () => {
    const testFixture = fixture(host([]));
    controllers.push(testFixture.controller);
    await testFixture.controller.start({ autoProbe: false });

    expect(testFixture.controller.getSnapshot()).toMatchObject({
      connectionStatus: "offline",
      activeConnectionId: null,
      client: null,
      probeByConnectionId: new Map(),
    });
    expect(testFixture.client.connectCalls).toBe(0);
  });
});
