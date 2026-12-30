import { afterEach, describe, expect, it } from "vitest";
import { DaemonClient, type ConnectionState } from "@getpaseo/client/internal/daemon-client";
import { defaultHostAppearance } from "@/hosts/appearance";
import type { HostConnection, HostProfile } from "@/types/host-connection";
import { HostRuntimeController, type HostRuntimeControllerDeps } from "./host-runtime";

class LaneClient extends DaemonClient {
  private state: ConnectionState = { status: "idle" };
  private listeners = new Set<(state: ConnectionState) => void>();
  readonly reconnectChanges: boolean[] = [];
  closeCalls = 0;

  constructor(readonly name: string) {
    super({
      url: `ws://${name}.lane/ws`,
      clientId: `client-${name}`,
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

  setReconnectEnabled(enabled: boolean): void {
    this.reconnectChanges.push(enabled);
  }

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

function host(serverId: string, connections: HostConnection[]): HostProfile {
  return {
    serverId,
    label: serverId,
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections,
    preferredConnectionId: connections[0]?.id ?? null,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  };
}

function connection(id: string): HostConnection {
  return { id, type: "directTcp", endpoint: `${id}.lane.test:6767` };
}

interface DeferredValue<Value> {
  promise: Promise<Value>;
  resolve(value: Value): void;
}

function createDeferredValue<Value>(): DeferredValue<Value> {
  let resolvePromise: ((value: Value) => void) | undefined;
  const promise = new Promise<Value>((resolve) => {
    resolvePromise = resolve;
  });
  return {
    promise,
    resolve(value) {
      if (!resolvePromise) throw new Error("Deferred value has not initialized");
      resolvePromise(value);
    },
  };
}

function deps(clientIds: string[], mountEvents: string[]): HostRuntimeControllerDeps {
  return {
    createClient: ({ connection: selected }) => new LaneClient(selected.id),
    connectToDaemon: async () => {
      throw new Error("probe transport is not part of this lane");
    },
    getClientId: async () => clientIds[0] ?? "lane-client",
    mountClientHandlers: ({ connection: selected }) => {
      mountEvents.push(`mount:${selected.id}`);
      return () => mountEvents.push(`unmount:${selected.id}`);
    },
  };
}

describe("host runtime lane D switching and stale recovery", () => {
  const controllers: HostRuntimeController[] = [];

  afterEach(async () => {
    for (const controller of controllers.splice(0).toReversed()) await controller.stop();
  });

  it("switches active connections, releases the previous client, and keeps event ownership current", async () => {
    const mountEvents: string[] = [];
    const first = new LaneClient("first");
    const second = new LaneClient("second");
    first.setConnectionState({ status: "connected" });
    second.setConnectionState({ status: "connected" });
    const controller = new HostRuntimeController({
      host: host("server-lane", [connection("first"), connection("second")]),
      deps: deps(["client-lane"], mountEvents),
    });
    controllers.push(controller);

    await controller.activateConnection({ connectionId: "first", existingClient: first });
    expect(controller.getSnapshot()).toMatchObject({
      activeConnectionId: "first",
      connectionStatus: "online",
      client: first,
      clientGeneration: 1,
    });

    await controller.activateConnection({ connectionId: "second", existingClient: second });
    expect(controller.getSnapshot()).toMatchObject({
      activeConnectionId: "second",
      connectionStatus: "online",
      client: second,
      clientGeneration: 2,
    });
    expect(first.closeCalls).toBe(1);
    expect(mountEvents).toEqual(["mount:first", "unmount:first", "mount:second"]);
  });

  it("drops an activation that becomes stale while resolving the client id", async () => {
    const clientIdDeferred = createDeferredValue<string>();
    const client = new LaneClient("stale");
    const mountEvents: string[] = [];
    const controller = new HostRuntimeController({
      host: host("server-lane", [connection("stale")]),
      deps: {
        ...deps([], mountEvents),
        getClientId: () => clientIdDeferred.promise,
      },
    });
    controllers.push(controller);

    const activation = controller.activateConnection({
      connectionId: "stale",
      existingClient: client,
    });
    await controller.stop();
    clientIdDeferred.resolve("late-client");
    await activation;

    expect(controller.getSnapshot()).toMatchObject({
      connectionStatus: "offline",
      activeConnectionId: null,
      client: null,
      clientGeneration: 0,
    });
    expect(client.closeCalls).toBe(1);
    expect(mountEvents).toEqual([]);
  });

  it("recovers directory status after an error without losing the online connection", async () => {
    const client = new LaneClient("directory");
    client.setConnectionState({ status: "connected" });
    const controller = new HostRuntimeController({
      host: host("server-lane", [connection("directory")]),
      deps: deps(["client-lane"], []),
    });
    controllers.push(controller);
    await controller.activateConnection({ connectionId: "directory", existingClient: client });

    controller.markAgentDirectorySyncLoading();
    controller.markAgentDirectorySyncError("directory request failed");
    expect(controller.getSnapshot()).toMatchObject({
      connectionStatus: "online",
      agentDirectoryStatus: "error_before_first_success",
      agentDirectoryError: "directory request failed",
      hasEverLoadedAgentDirectory: false,
    });

    controller.markAgentDirectorySyncLoading();
    controller.markAgentDirectorySyncReady();
    expect(controller.getSnapshot()).toMatchObject({
      connectionStatus: "online",
      agentDirectoryStatus: "ready",
      agentDirectoryError: null,
      hasEverLoadedAgentDirectory: true,
    });
  });
});
