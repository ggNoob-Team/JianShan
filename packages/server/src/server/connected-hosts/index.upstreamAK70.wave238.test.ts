import { afterEach, describe, expect, it, vi } from "vitest";
import { createTempDir } from "../../test-utils/temp-dir.js";
import { ConnectedHosts } from "./index.js";

const { state, createHostClient } = vi.hoisted(() => {
  const memoryState = { clients: [] as MemoryHostClient[] };
  class MemoryHostClient {
    readonly connection: string;
    readonly info: Record<string, unknown>;
    readonly listeners: Array<(status: { status: string }) => void> = [];
    isConnected = false;
    helloRejection: Error | null = null;
    closeCalls = 0;

    constructor(connection: string) {
      this.connection = connection;
      this.info = {
        status: "server_info",
        serverId: "remote-memory",
        version: "wave238",
        features: { connectedHosts: true, hostMultiplexing: true },
        permissions: ["daemon.read"],
      };
      memoryState.clients.push(this);
    }

    getLastServerInfoMessage(): Record<string, unknown> {
      return this.info;
    }

    subscribeConnectionStatus(listener: (status: { status: string }) => void): () => void {
      this.listeners.push(listener);
      return () => {
        const index = this.listeners.indexOf(listener);
        if (index >= 0) this.listeners.splice(index, 1);
      };
    }

    async connect(): Promise<void> {}

    async close(): Promise<void> {
      this.closeCalls += 1;
      this.isConnected = false;
    }

    emit(status: string): void {
      this.isConnected = status === "connected";
      for (const listener of this.listeners.slice()) listener({ status });
    }
  }

  return {
    state: memoryState,
    createHostClient: (connection: string) => new MemoryHostClient(connection),
  };
});

vi.mock("@getpaseo/client/node", async () => {
  const actual =
    await vi.importActual<typeof import("@getpaseo/client/node")>("@getpaseo/client/node");
  return {
    ...actual,
    createHostTransportFactory: vi.fn(() => () => ({})),
    createHostClient,
  };
});

const owner = { sourceId: "source-owner", manageSources: false };

afterEach(() => {
  state.clients.length = 0;
  vi.useRealTimers();
});

describe("ConnectedHosts Wave238 memory lifecycle and permissions", () => {
  it("accepts an in-memory host handshake and publishes its online identity", async () => {
    const home = await createTempDir("paseo-connected-hosts-wave238-");
    const hosts = new ConnectedHosts({ home, self: { serverId: "self", label: "Self" } });
    try {
      const added = await hosts.add(
        {
          connection: "ws://memory.test:6767",
          label: "Memory host",
          metadata: {},
          sourceKey: "memory-key",
        },
        owner,
      );
      expect(added).toMatchObject({ status: "connecting", source: { key: "memory-key" } });
      expect(state.clients).toHaveLength(1);

      state.clients[0]?.emit("connected");
      await vi.waitFor(async () => {
        expect((await hosts.listAll()).hosts[0]?.status).toBe("online");
      });
      const directory = await hosts.listAll();
      expect(directory.hosts).toEqual([
        expect.objectContaining({
          registrationId: added.registrationId,
          serverId: "remote-memory",
          status: "online",
          version: "wave238",
          permissions: ["daemon.read"],
        }),
      ]);
    } finally {
      await hosts.close();
    }
  });

  it("turns a self-host identity into a terminal error without retaining a live client", async () => {
    const home = await createTempDir("paseo-connected-hosts-wave238-");
    const hosts = new ConnectedHosts({ home, self: { serverId: "self", label: "Self" } });
    try {
      const added = await hosts.add(
        { connection: "ws://memory.test:6767", label: "Loopback", metadata: {} },
        owner,
      );
      const client = state.clients[0];
      if (!client) throw new Error("Expected memory host client");
      client.info.serverId = "self";
      client.emit("connected");
      await vi.waitFor(async () => {
        expect((await hosts.listAll()).hosts[0]?.status).toBe("error");
      });

      expect(await hosts.listAll()).toMatchObject({
        hosts: [
          expect.objectContaining({
            registrationId: added.registrationId,
            status: "error",
            serverId: "self",
          }),
        ],
      });
      expect(client.closeCalls).toBe(1);
    } finally {
      await hosts.close();
    }
  });

  it("enforces source ownership while allowing the owner to disable and remove a registration", async () => {
    const home = await createTempDir("paseo-connected-hosts-wave238-");
    const hosts = new ConnectedHosts({ home, self: { serverId: "self", label: "Self" } });
    try {
      const added = await hosts.add(
        { connection: "ws://memory.test:6767", label: "Protected", metadata: {} },
        owner,
      );
      await expect(
        hosts.update(
          added.registrationId,
          { label: "intruder" },
          { sourceId: "other", manageSources: false },
        ),
      ).rejects.toMatchObject({ code: "permission_denied" });
      await expect(
        hosts.remove(added.registrationId, { sourceId: "other", manageSources: false }),
      ).rejects.toMatchObject({ code: "permission_denied" });

      const disabled = await hosts.update(added.registrationId, { enabled: false }, owner);
      expect(disabled).toMatchObject({ status: "disabled", enabled: false });
      await hosts.remove(added.registrationId, owner);
      expect((await hosts.listAll()).hosts).toEqual([]);
    } finally {
      await hosts.close();
    }
  });

  it("recovers a disconnected host through the bounded in-memory retry lifecycle", async () => {
    vi.useFakeTimers();
    const home = await createTempDir("paseo-connected-hosts-wave238-");
    const hosts = new ConnectedHosts({ home, self: { serverId: "self", label: "Self" } });
    try {
      const added = await hosts.add(
        { connection: "ws://memory.test:6767", label: "Recoverable", metadata: {} },
        owner,
      );
      const first = state.clients[0];
      if (!first) throw new Error("Expected first memory host client");
      first.info.features = { connectedHosts: false, hostMultiplexing: false };
      first.emit("connected");
      await vi.waitFor(async () => {
        expect((await hosts.listAll()).hosts[0]?.status).toBe("offline");
      });

      await vi.advanceTimersByTimeAsync(1_500);
      const second = state.clients[1];
      if (!second) throw new Error("Expected retry memory host client");
      second.emit("connected");
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(async () => {
        expect((await hosts.listAll()).hosts[0]?.status).toBe("online");
      });
      expect((await hosts.listAll()).hosts).toEqual([
        expect.objectContaining({ registrationId: added.registrationId, status: "online" }),
      ]);
    } finally {
      await hosts.close();
    }
  });
});
