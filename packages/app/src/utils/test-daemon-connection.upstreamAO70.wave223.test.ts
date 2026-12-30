import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClientConfig } from "@getpaseo/client/internal/daemon-client";
import type { DaemonConnectionDependencies, DaemonProbeClient } from "./test-daemon-connection";
import {
  buildClientConfig,
  connectAndProbe,
  DaemonConnectionTestError,
} from "./test-daemon-connection";

interface MemoryProbeOptions {
  connectError?: Error;
  serverInfo?: { serverId: string; hostname: string | null } | null;
  hang?: boolean;
  lastError?: string | null;
}

class MemoryProbeClient implements DaemonProbeClient {
  readonly lastError: string | null;
  readonly helloRejection = null;
  readonly authFailureReason = null;
  closeCalls = 0;
  private readonly connectError: Error | null;
  private readonly hang: boolean;
  private readonly serverInfo: { serverId: string; hostname: string | null } | null;

  constructor(options: MemoryProbeOptions) {
    this.connectError = options.connectError ?? null;
    this.hang = options.hang === true;
    this.lastError = options.lastError ?? null;
    this.serverInfo =
      options.serverInfo === undefined
        ? { serverId: "synthetic-server", hostname: "synthetic-host" }
        : options.serverInfo;
  }

  connect(): Promise<void> {
    if (this.hang) return new Promise<void>(() => undefined);
    if (this.connectError) return Promise.reject(this.connectError);
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.closeCalls += 1;
    return Promise.resolve();
  }

  getLastServerInfoMessage(): { serverId: string; hostname: string | null } | null {
    return this.serverInfo;
  }
}

function createConfig(): Promise<DaemonClientConfig> {
  return buildClientConfig(
    { id: "synthetic-direct", type: "directTcp", endpoint: "synthetic.invalid:6767" },
    "synthetic-server",
    {},
    {
      getClientId: async () => "synthetic-client",
      resolveAppVersion: () => "synthetic-version",
      createDesktopTransportFactory: () => null,
      buildDesktopTransportUrl: () => "paseo+desktop://synthetic",
    },
  );
}

function createProbeDeps(
  factory: () => MemoryProbeClient,
): Pick<DaemonConnectionDependencies<MemoryProbeClient>, "createClient"> {
  return { createClient: () => factory() };
}

beforeEach(() => {
  vi.useRealTimers();
});

describe("test-daemon-connection upstream AO70 Wave223", () => {
  it("classifies a successful in-memory connection and releases it exactly once", async () => {
    const config = await createConfig();
    const clients: MemoryProbeClient[] = [];
    const result = await connectAndProbe(
      config,
      1000,
      createProbeDeps(() => {
        const client = new MemoryProbeClient({});
        clients.push(client);
        return client;
      }),
    );

    expect(result.serverId).toBe("synthetic-server");
    expect(result.hostname).toBe("synthetic-host");
    expect(clients[0]?.closeCalls).toBe(0);
    await result.client.close();
    expect(clients[0]?.closeCalls).toBe(1);
  });

  it("classifies missing server info as a test error and closes the probe client", async () => {
    const config = await createConfig();
    const clients: MemoryProbeClient[] = [];
    const pending = connectAndProbe(
      config,
      1000,
      createProbeDeps(() => {
        const client = new MemoryProbeClient({ serverInfo: null });
        clients.push(client);
        return client;
      }),
    );

    await expect(pending).rejects.toMatchObject({
      name: "DaemonConnectionTestError",
      message: "Missing server info message",
      reason: "Missing server info message",
    });
    expect(clients[0]?.closeCalls).toBe(1);
  });

  it("turns a timeout into a visible error, releases the timed-out client, and allows recovery", async () => {
    vi.useFakeTimers();
    const config = await createConfig();
    let attempts = 0;
    const clients: MemoryProbeClient[] = [];
    const pending = connectAndProbe(
      config,
      50,
      createProbeDeps(() => {
        attempts += 1;
        const client = new MemoryProbeClient({ hang: attempts === 1 });
        clients.push(client);
        return client;
      }),
    ).then(
      (result) => ({ ok: true as const, result }),
      (error) => ({
        error: error instanceof Error ? error : new Error(String(error)),
        ok: false as const,
      }),
    );

    await vi.advanceTimersByTimeAsync(50);
    const timeoutResult = await pending;
    if (timeoutResult.ok) throw new Error("The synthetic probe unexpectedly succeeded");
    expect(timeoutResult.error).toBeInstanceOf(DaemonConnectionTestError);
    expect(timeoutResult.error).toMatchObject({
      message: "Connection timed out",
      reason: "Connection timed out",
    });
    expect(clients[0]?.closeCalls).toBe(1);

    const recovered = await connectAndProbe(
      config,
      50,
      createProbeDeps(() => {
        const client = new MemoryProbeClient({});
        clients.push(client);
        return client;
      }),
    );
    expect(recovered.serverId).toBe("synthetic-server");
    expect(clients).toHaveLength(2);
  });
});
