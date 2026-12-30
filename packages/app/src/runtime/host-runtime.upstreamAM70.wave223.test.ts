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
  unsubscribe: ReturnType<typeof vi.fn>;
}

const connection: HostConnection = {
  id: "direct:memory-recovery:6767",
  type: "directTcp",
  endpoint: "memory-recovery:6767",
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

function createMemoryClient(): MemoryClient {
  const client = new DaemonClient({
    url: "ws://host-runtime-wave223.test/ws",
    clientId: "host-runtime-wave223-client",
    reconnect: { enabled: false },
    transportFactory: () => createTransport(),
  });
  let listener: ((state: ConnectionState) => void) | null = null;
  const unsubscribe = vi.fn(() => {
    listener = null;
  });
  vi.spyOn(client, "subscribeConnectionStatus").mockImplementation((next) => {
    listener = next;
    next({ status: "connected" });
    return unsubscribe;
  });
  vi.spyOn(client, "getConnectionState").mockReturnValue({ status: "connected" });
  vi.spyOn(client, "getLastLivenessRttMs").mockReturnValue(11);
  vi.spyOn(client, "measureLatency").mockResolvedValue(11);
  const closeCalls = { count: 0 };
  vi.spyOn(client, "close").mockImplementation(async () => {
    closeCalls.count += 1;
  });
  return {
    client,
    emitStatus: (state) => listener?.(state),
    closeCalls,
    unsubscribe,
  };
}

function createHost(): HostProfile {
  return {
    serverId: "srv_wave223",
    label: "Wave 223 memory host",
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections: [connection],
    preferredConnectionId: connection.id,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  };
}

function createDeps(memory: MemoryClient): HostRuntimeControllerDeps {
  return {
    createClient: () => {
      throw new Error("createClient should not run for the adopted memory client");
    },
    connectToDaemon: async ({ host }) => ({
      client: memory.client,
      serverId: host.serverId,
      hostname: host.label,
    }),
    getClientId: async () => "wave223-memory-client-id",
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("HostRuntimeController Wave223 disconnected state recovery", () => {
  it("treats a reasonless disconnect as offline, preserves the route, and recovers through connecting", async () => {
    const memory = createMemoryClient();
    const controller = new HostRuntimeController({ host: createHost(), deps: createDeps(memory) });

    await controller.start({ autoProbe: false });
    const onlineEpoch = controller.getSnapshot().connectionEpoch;
    expect(controller.getSnapshot()).toMatchObject({
      activeConnectionId: connection.id,
      connectionStatus: "online",
      activeConnection: {
        type: "directTcp",
        endpoint: connection.endpoint,
      },
      client: memory.client,
      lastError: null,
    });

    memory.emitStatus({ status: "disconnected" });
    expect(controller.getSnapshot()).toMatchObject({
      activeConnectionId: connection.id,
      connectionStatus: "offline",
      activeConnection: {
        type: "directTcp",
        endpoint: connection.endpoint,
      },
      client: memory.client,
      lastError: null,
      connectionEpoch: onlineEpoch,
    });

    memory.emitStatus({ status: "connecting", attempt: 1 });
    expect(controller.getSnapshot()).toMatchObject({
      activeConnectionId: connection.id,
      connectionStatus: "connecting",
      client: memory.client,
      lastError: null,
    });

    memory.emitStatus({ status: "connected" });
    expect(controller.getSnapshot()).toMatchObject({
      activeConnectionId: connection.id,
      connectionStatus: "online",
      client: memory.client,
      lastError: null,
      connectionEpoch: onlineEpoch + 1,
    });

    await controller.stop();
    expect(memory.unsubscribe).toHaveBeenCalledTimes(1);
    expect(memory.closeCalls.count).toBe(1);
    expect(controller.getSnapshot().connectionStatus).toBe("offline");
  });
});
