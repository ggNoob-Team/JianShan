import { afterEach, describe, expect, it } from "vitest";
import { DaemonClient, type ConnectionState } from "@getpaseo/client/internal/daemon-client";
import { defaultHostAppearance } from "@/hosts/appearance";
import type { HostConnection, HostProfile } from "@/types/host-connection";
import { HostRuntimeController, type HostRuntimeControllerDeps } from "./host-runtime";

class OfflineLaneClient extends DaemonClient {
  private state: ConnectionState = { status: "idle" };
  private listeners = new Set<(state: ConnectionState) => void>();
  closeCalls = 0;

  constructor() {
    super({
      url: "ws://host-runtime.lane/ws",
      clientId: "host-runtime-lane",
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
    this.setConnectionState({ status: "connected" });
  }
  async close(): Promise<void> {
    this.closeCalls += 1;
    this.setConnectionState({ status: "disconnected", reason: "client_closed" });
  }
  setReconnectEnabled(_enabled: boolean): void {}
  subscribeConnectionStatus(listener: (state: ConnectionState) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }
  setConnectionState(state: ConnectionState): void {
    this.state = state;
    for (const listener of this.listeners) listener(state);
  }
}

function host(): HostProfile {
  const connection: HostConnection = {
    id: "direct:lane-host",
    type: "directTcp",
    endpoint: "lane-host.test:6767",
  };
  return {
    serverId: "stored-server",
    label: "Stored host",
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections: [connection],
    preferredConnectionId: connection.id,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  };
}

function controllerDeps(): HostRuntimeControllerDeps {
  return {
    createClient: () => new OfflineLaneClient(),
    connectToDaemon: async () => {
      throw new Error("offline probe transport");
    },
    getClientId: async () => "lane-client",
  };
}

describe("host runtime lane D70f recovery workflows", () => {
  const controllers: HostRuntimeController[] = [];

  afterEach(async () => {
    for (const controller of controllers.splice(0).toReversed()) await controller.stop();
  });

  it("recovers from a startup error through a real connection activation", async () => {
    const runtime = new HostRuntimeController({ host: host(), deps: controllerDeps() });
    controllers.push(runtime);
    runtime.markStartupError("daemon unavailable");
    expect(runtime.getSnapshot()).toMatchObject({
      connectionStatus: "error",
      lastError: "daemon unavailable",
      activeConnectionId: null,
      client: null,
    });

    const client = new OfflineLaneClient();
    client.setConnectionState({ status: "connected" });
    await runtime.activateConnection({ connectionId: "direct:lane-host", existingClient: client });
    expect(runtime.getSnapshot()).toMatchObject({
      connectionStatus: "online",
      lastError: null,
      activeConnectionId: "direct:lane-host",
      client,
      clientGeneration: 1,
    });
  });

  it("publishes a reconciled daemon identity without losing the active transport", async () => {
    const runtime = new HostRuntimeController({ host: host(), deps: controllerDeps() });
    controllers.push(runtime);
    const client = new OfflineLaneClient();
    client.setConnectionState({ status: "connected" });
    await runtime.activateConnection({ connectionId: "direct:lane-host", existingClient: client });
    const snapshots: string[] = [];
    const unsubscribe = runtime.subscribe(() => snapshots.push(runtime.getSnapshot().serverId));

    runtime.adoptReconciledServerId("daemon-server");
    expect(runtime.getSnapshot()).toMatchObject({
      serverId: "daemon-server",
      connectionStatus: "online",
      activeConnectionId: "direct:lane-host",
      client,
    });
    expect(snapshots).toEqual(["daemon-server"]);
    unsubscribe();
  });
});
