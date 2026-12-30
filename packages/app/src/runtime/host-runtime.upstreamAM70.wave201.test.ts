import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DaemonClient,
  type ConnectionState,
  type DaemonTransport,
} from "@getpaseo/client/internal/daemon-client";
import { defaultHostAppearance } from "@/hosts/appearance";
import type { HostConnection, HostProfile } from "@/types/host-connection";
import { HostRuntimeController, type HostRuntimeControllerDeps } from "./host-runtime";

interface MemoryClient {
  client: DaemonClient;
  emitStatus: (state: ConnectionState) => void;
  closeCalls: { count: number };
  statusUnsubscribe: ReturnType<typeof vi.fn>;
}

const connection: HostConnection = {
  id: "direct:memory:6767",
  type: "directTcp",
  endpoint: "memory:6767",
};

function createTransport(): DaemonTransport {
  return {
    send: () => undefined,
    close: () => undefined,
    onMessage: () => () => undefined,
    onOpen: () => () => undefined,
    onClose: () => () => undefined,
    onError: () => () => undefined,
  };
}

function createMemoryClient(latencyMs: number): MemoryClient {
  const client = new DaemonClient({
    url: "ws://host-runtime-memory.test/ws",
    clientId: "host-runtime-memory-client",
    reconnect: { enabled: false },
    transportFactory: () => createTransport(),
  });
  let statusListener: ((state: ConnectionState) => void) | null = null;
  const statusUnsubscribe = vi.fn(() => {
    statusListener = null;
  });
  vi.spyOn(client, "subscribeConnectionStatus").mockImplementation((listener) => {
    statusListener = listener;
    listener({ status: "connected" });
    return statusUnsubscribe;
  });
  vi.spyOn(client, "getConnectionState").mockReturnValue({ status: "connected" });
  vi.spyOn(client, "getLastLivenessRttMs").mockReturnValue(latencyMs);
  vi.spyOn(client, "measureLatency").mockResolvedValue(latencyMs);
  const closeCalls = { count: 0 };
  vi.spyOn(client, "close").mockImplementation(async () => {
    closeCalls.count += 1;
  });
  return {
    client,
    emitStatus: (state) => statusListener?.(state),
    closeCalls,
    statusUnsubscribe,
  };
}

function createHost(): HostProfile {
  return {
    serverId: "srv_memory",
    label: "Memory host",
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections: [connection],
    preferredConnectionId: connection.id,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  };
}

function createDeps(
  clients: readonly MemoryClient[],
  connectCalls: { count: number },
): HostRuntimeControllerDeps {
  return {
    createClient: () => {
      throw new Error("replacement client was not expected");
    },
    connectToDaemon: async ({ host }) => {
      const current = clients[connectCalls.count];
      connectCalls.count += 1;
      if (!current) throw new Error("memory connection exhausted");
      return { client: current.client, serverId: host.serverId, hostname: host.label };
    },
    getClientId: async () => "memory-client-id",
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("HostRuntimeController Wave201 memory recovery", () => {
  it("recovers from a disconnected active client and releases its status subscription on stop", async () => {
    const memory = createMemoryClient(12);
    const connectCalls = { count: 0 };
    const controller = new HostRuntimeController({
      host: createHost(),
      deps: createDeps([memory], connectCalls),
    });

    await controller.start({ autoProbe: false });
    expect(controller.getSnapshot()).toMatchObject({
      activeConnectionId: connection.id,
      connectionStatus: "online",
      lastError: null,
      client: memory.client,
    });

    memory.emitStatus({ status: "disconnected", reason: "transport lost" });
    expect(controller.getSnapshot()).toMatchObject({
      activeConnectionId: connection.id,
      connectionStatus: "error",
      lastError: "transport lost",
      client: memory.client,
    });

    memory.emitStatus({ status: "connected" });
    expect(controller.getSnapshot()).toMatchObject({
      activeConnectionId: connection.id,
      connectionStatus: "online",
      lastError: null,
      client: memory.client,
    });

    await controller.stop();
    expect(memory.statusUnsubscribe).toHaveBeenCalledTimes(1);
    expect(memory.closeCalls.count).toBe(1);
    expect(connectCalls.count).toBe(1);
  });

  it("retries a failed in-memory probe after clearing refusal state and reaches online", async () => {
    const recovered = createMemoryClient(8);
    const connectCalls = { count: 0 };
    const controller = new HostRuntimeController({
      host: createHost(),
      deps: {
        ...createDeps([recovered], connectCalls),
        connectToDaemon: async () => {
          connectCalls.count += 1;
          if (connectCalls.count === 1) throw new Error("temporary memory failure");
          return {
            client: recovered.client,
            serverId: "srv_memory",
            hostname: "Memory host",
          };
        },
      },
    });

    await controller.runProbeCycleNow();
    expect(controller.getSnapshot().probeByConnectionId.get(connection.id)).toEqual({
      status: "unavailable",
      latencyMs: null,
    });

    await controller.runProbeCycleNow({ clearRefusals: true });
    expect(controller.getSnapshot()).toMatchObject({
      activeConnectionId: connection.id,
      connectionStatus: "online",
      lastError: null,
      client: recovered.client,
    });
    expect(connectCalls.count).toBe(2);

    await controller.stop();
    expect(recovered.closeCalls.count).toBe(1);
  });
});
