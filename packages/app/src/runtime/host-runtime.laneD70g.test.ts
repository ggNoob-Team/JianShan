import { afterEach, describe, expect, it } from "vitest";
import { DaemonClient, type ConnectionState } from "@getpaseo/client/internal/daemon-client";
import { defaultHostAppearance } from "@/hosts/appearance";
import type { HostConnection, HostProfile } from "@/types/host-connection";
import { HostRuntimeController, type HostRuntimeControllerDeps } from "./host-runtime";

class RuntimeClient extends DaemonClient {
  private state: ConnectionState = { status: "idle" };
  private listeners = new Set<(state: ConnectionState) => void>();
  connectCalls = 0;
  closeCalls = 0;
  reconnectStates: boolean[] = [];

  constructor(readonly label: string) {
    super({
      url: `ws://${label}.offline/ws`,
      clientId: `client-${label}`,
      reconnect: { enabled: false },
    });
  }

  get isConnected(): boolean {
    return this.state.status === "connected";
  }
  get lastError(): string | null {
    return this.state.status === "disconnected" ? (this.state.reason ?? null) : null;
  }
  get authFailureReason(): null {
    return null;
  }
  getConnectionState(): ConnectionState {
    return this.state;
  }
  async connect(): Promise<void> {
    this.connectCalls += 1;
    this.setConnectionState({ status: "connected" });
  }
  async close(): Promise<void> {
    this.closeCalls += 1;
    this.setConnectionState({ status: "disconnected", reason: "client_closed" });
  }
  async measureLatency(): Promise<number> {
    return 4;
  }
  getLastLivenessRttMs(): number {
    return 4;
  }
  setReconnectEnabled(enabled: boolean): void {
    this.reconnectStates.push(enabled);
  }
  subscribeConnectionStatus(listener: (state: ConnectionState) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }
  emit(state: ConnectionState): void {
    this.setConnectionState(state);
  }
  private setConnectionState(state: ConnectionState): void {
    this.state = state;
    for (const listener of this.listeners) listener(state);
  }
}

function makeHost(password?: string): HostProfile {
  const direct: HostConnection = {
    id: "direct:lane-g",
    type: "directTcp",
    endpoint: "lane-g.offline:6767",
  };
  return {
    serverId: "lane-g-server",
    ...(password ? { password } : {}),
    label: "Lane G host",
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections: [direct],
    preferredConnectionId: direct.id,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  };
}

function deps(created: RuntimeClient[]): HostRuntimeControllerDeps {
  return {
    createClient: () => {
      const client = new RuntimeClient(`created-${created.length}`);
      created.push(client);
      return client;
    },
    connectToDaemon: async () => {
      throw new Error("offline probe");
    },
    getClientId: async () => "lane-g-client",
  };
}

describe("host runtime lane D70g public recovery", () => {
  const controllers: HostRuntimeController[] = [];

  afterEach(async () => {
    for (const controller of controllers.splice(0).toReversed()) await controller.stop();
  });

  it("makes start idempotent, forwards client status events, and fully stops the active client", async () => {
    const created: RuntimeClient[] = [];
    const controller = new HostRuntimeController({ host: makeHost(), deps: deps(created) });
    controllers.push(controller);
    const initial = new RuntimeClient("initial");
    initial.emit({ status: "connected" });

    await controller.start({
      autoProbe: false,
      initialConnection: { connectionId: "direct:lane-g", existingClient: initial },
    });
    const firstClient = initial;
    expect(controller.getClient()).toBe(firstClient);
    const generation = controller.getSnapshot().clientGeneration;

    await controller.start({ autoProbe: false });
    expect(controller.getClient()).toBe(firstClient);
    expect(controller.getSnapshot().clientGeneration).toBe(generation);

    firstClient.emit({ status: "disconnected", reason: "transport lost" });
    expect(controller.getSnapshot()).toMatchObject({
      connectionStatus: "error",
      lastError: "transport lost",
      activeConnectionId: "direct:lane-g",
      client: firstClient,
    });

    await controller.stop();
    expect(firstClient.closeCalls).toBe(1);
    expect(controller.getSnapshot()).toMatchObject({
      connectionStatus: "offline",
      activeConnectionId: null,
      client: null,
    });
  });

  it("re-activates the selected connection after a password change and preserves the latest host metadata", async () => {
    const created: RuntimeClient[] = [];
    const initial = new RuntimeClient("password-initial");
    initial.emit({ status: "connected" });
    const controller = new HostRuntimeController({
      host: makeHost("old-password"),
      deps: deps(created),
    });
    controllers.push(controller);
    await controller.activateConnection({ connectionId: "direct:lane-g", existingClient: initial });

    const replacement = new RuntimeClient("password-replacement");
    replacement.emit({ status: "connected" });
    await controller.updateHost(makeHost("new-password"), {
      initialConnection: { connectionId: "direct:lane-g", existingClient: replacement },
    });

    expect(initial.closeCalls).toBe(1);
    expect(controller.getClient()).toBe(replacement);
    expect(controller.getSnapshot()).toMatchObject({
      connectionStatus: "online",
      activeConnectionId: "direct:lane-g",
      client: replacement,
      clientGeneration: 2,
    });
  });

  it("keeps a ready directory baseline while surfacing a later refresh error and returning to ready", async () => {
    const controller = new HostRuntimeController({ host: makeHost(), deps: deps([]) });
    controllers.push(controller);
    const client = new RuntimeClient("directory-baseline");
    client.emit({ status: "connected" });
    await controller.activateConnection({ connectionId: "direct:lane-g", existingClient: client });

    controller.markAgentDirectorySyncLoading();
    controller.markAgentDirectorySyncReady();
    controller.markAgentDirectorySyncLoading();
    controller.markAgentDirectorySyncError("refresh failed");
    expect(controller.getSnapshot()).toMatchObject({
      connectionStatus: "online",
      agentDirectoryStatus: "error_after_ready",
      agentDirectoryError: "refresh failed",
      hasEverLoadedAgentDirectory: true,
    });

    controller.markAgentDirectorySyncIdle();
    expect(controller.getSnapshot()).toMatchObject({
      agentDirectoryStatus: "ready",
      agentDirectoryError: null,
      hasEverLoadedAgentDirectory: true,
    });
  });
});
