import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HubEnrollmentRejectedError, DirectHubRelationshipRemote } from "./relationship-remote.js";
import type {
  HubEnrollment,
  HubPermissionUpdate,
  HubRevocation,
  HubSocketEvents,
} from "./relationship-remote.js";

const { MockWebSocket, proxyAgent } = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void;
  interface RegisteredListener {
    callback: Listener;
    once: boolean;
  }

  class MemoryWebSocket {
    static readonly OPEN = 1;
    static readonly CLOSED = 3;
    static readonly instances: MemoryWebSocket[] = [];

    readonly url: string;
    readonly options: unknown;
    readonly listeners = new Map<string, RegisteredListener[]>();
    readyState = 0;
    terminateCalls = 0;
    pingCalls = 0;

    constructor(url: string, options: unknown) {
      this.url = url;
      this.options = options;
      MemoryWebSocket.instances.push(this);
    }

    static reset(): void {
      MemoryWebSocket.instances.length = 0;
    }

    on(event: string, callback: Listener): this {
      const listeners = this.listeners.get(event) ?? [];
      listeners.push({ callback, once: false });
      this.listeners.set(event, listeners);
      return this;
    }

    once(event: string, callback: Listener): this {
      const listeners = this.listeners.get(event) ?? [];
      listeners.push({ callback, once: true });
      this.listeners.set(event, listeners);
      return this;
    }

    emit(event: string, ...args: unknown[]): void {
      const listeners = this.listeners.get(event) ?? [];
      this.listeners.set(
        event,
        listeners.filter((listener) => !listener.once),
      );
      for (const listener of listeners) listener.callback(...args);
    }

    ping(_data: unknown, _mask: unknown, callback: (error?: Error) => void): void {
      this.pingCalls += 1;
      callback();
    }

    terminate(): void {
      this.terminateCalls += 1;
      this.readyState = MemoryWebSocket.CLOSED;
    }
  }

  return {
    MockWebSocket: MemoryWebSocket,
    proxyAgent: vi.fn(() => ({ kind: "memory-proxy-agent" })),
  };
});

vi.mock("ws", () => ({ WebSocket: MockWebSocket }));
vi.mock("../network/index.js", () => ({ webSocketProxyAgent: proxyAgent }));

const enrollment: HubEnrollment = {
  daemonId: "daemon-1",
  idempotencyKey: "ceremony-1",
  hubOrigin: "https://hub.test",
  token: "one-time-token",
  hostname: "test-daemon.local",
  serverId: "server-1",
  daemonPublicKey: "sha256:public-key",
  credentialVerifier: "credential-verifier",
  permissions: ["hub.execute"],
};

function enrollmentResult(webSocketUrl = "wss://hub.test/daemon") {
  return {
    daemonId: enrollment.daemonId,
    permissions: enrollment.permissions,
    webSocketUrl,
  };
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function installFetch(): ReturnType<typeof vi.fn<typeof fetch>> {
  const fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function requestBody(init: RequestInit | undefined): Record<string, unknown> {
  if (typeof init?.body !== "string") throw new Error("Expected a JSON request body");
  return JSON.parse(init.body) as Record<string, unknown>;
}

function rejectOnAbort(reject: (reason?: unknown) => void): () => void {
  return () => reject(new Error("aborted"));
}

function abortablePendingFetch(_input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const signal = init?.signal;
  if (!signal) return Promise.reject(new Error("Expected an AbortSignal"));
  return new Promise<Response>((_resolve, reject) => {
    signal.addEventListener("abort", rejectOnAbort(reject), { once: true });
  });
}

describe("DirectHubRelationshipRemote", () => {
  beforeEach(() => {
    MockWebSocket.reset();
    proxyAgent.mockReset();
    proxyAgent.mockReturnValue({ kind: "memory-proxy-agent" });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("enrolls with the complete daemon payload and accepts a same-origin WebSocket", async () => {
    const fetchMock = installFetch();
    fetchMock.mockResolvedValue(jsonResponse(enrollmentResult()));
    const remote = new DirectHubRelationshipRemote();

    await expect(remote.enroll(enrollment)).resolves.toEqual(enrollmentResult());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://hub.test/api/daemons/enroll");
    expect(init).toMatchObject({
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer one-time-token",
      },
    });
    expect(requestBody(init)).toEqual({
      daemonId: "daemon-1",
      idempotencyKey: "ceremony-1",
      hostname: "test-daemon.local",
      serverId: "server-1",
      daemonPublicKey: "sha256:public-key",
      credentialVerifier: "credential-verifier",
      permissions: ["hub.execute"],
    });
  });

  it.each([401, 403] as const)(
    "maps enrollment HTTP %s to a terminal rejection",
    async (status) => {
      const fetchMock = installFetch();
      fetchMock.mockResolvedValue(new Response(null, { status }));
      const remote = new DirectHubRelationshipRemote();

      const caught = await remote.enroll(enrollment).catch((error: unknown) => error);

      expect(caught).toBeInstanceOf(HubEnrollmentRejectedError);
      if (!(caught instanceof HubEnrollmentRejectedError))
        throw new Error("Expected enrollment rejection");
      expect(caught.statusCode).toBe(status);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ["ftp://hub.test/daemon", "Hub WebSocket URL must use ws or wss"],
    ["wss://hub.test/daemon#fragment", "Hub WebSocket URL cannot include a fragment"],
    ["wss://other-hub.test/daemon", "Hub WebSocket URL must match the Hub origin"],
    ["wss://hub.test:444/daemon", "Hub WebSocket URL must match the Hub origin"],
  ] as const)("rejects an invalid enrolled transport (%s)", async (webSocketUrl, message) => {
    const fetchMock = installFetch();
    fetchMock.mockResolvedValue(jsonResponse(enrollmentResult(webSocketUrl)));
    const remote = new DirectHubRelationshipRemote();

    await expect(remote.enroll(enrollment)).rejects.toThrow(message);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("updates permissions and treats already-invalid revocations as released", async () => {
    const fetchMock = installFetch();
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ permissions: ["hub.execute", "workspace.read"] }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    const remote = new DirectHubRelationshipRemote();
    const permissionUpdate: HubPermissionUpdate = {
      daemonId: "daemon-1",
      hubOrigin: "https://hub.test",
      credential: "daemon-credential",
      permissions: ["hub.execute", "workspace.read"],
    };
    const revocation: HubRevocation = {
      daemonId: "daemon-1",
      hubOrigin: "https://hub.test",
      credential: "daemon-credential",
    };

    await expect(remote.updatePermissions(permissionUpdate)).resolves.toEqual({
      permissions: ["hub.execute", "workspace.read"],
    });
    await expect(remote.revoke(revocation)).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [updateUrl, updateInit] = fetchMock.mock.calls[0];
    expect(updateUrl).toBe("https://hub.test/api/daemons/daemon-1");
    expect(updateInit).toMatchObject({
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer daemon-credential",
      },
    });
    expect(requestBody(updateInit)).toEqual({
      permissions: ["hub.execute", "workspace.read"],
    });

    const [revokeUrl, revokeInit] = fetchMock.mock.calls[1];
    expect(revokeUrl).toBe("https://hub.test/api/daemons/daemon-1");
    expect(revokeInit).toMatchObject({
      method: "DELETE",
      headers: { authorization: "Bearer daemon-credential" },
    });
    expect(revokeInit?.body).toBeUndefined();
  });

  it("times out a cancelled request and remains usable for the next request", async () => {
    vi.useFakeTimers();
    const fetchMock = installFetch();
    fetchMock
      .mockImplementationOnce(abortablePendingFetch)
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    const remote = new DirectHubRelationshipRemote({ requestTimeoutMs: 25 });

    const timeoutExpectation = expect(
      remote.revoke({
        daemonId: "daemon-1",
        hubOrigin: "https://hub.test",
        credential: "daemon-credential",
      }),
    ).rejects.toThrow("Hub request timed out");
    await vi.advanceTimersByTimeAsync(25);
    await timeoutExpectation;

    await expect(
      remote.revoke({
        daemonId: "daemon-1",
        hubOrigin: "https://hub.test",
        credential: "daemon-credential",
      }),
    ).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("negotiates the mocked socket, clears heartbeat on close, and releases failed sockets", () => {
    const remote = new DirectHubRelationshipRemote();
    const events: HubSocketEvents = {
      connected: vi.fn(),
      rejected: vi.fn(),
      closed: vi.fn(),
      failed: vi.fn(),
    };
    const socket = remote.openSocket(
      {
        daemonId: "daemon-1",
        webSocketUrl: "wss://hub.test/daemon",
        credential: "daemon-credential",
      },
      events,
    );
    const mockSocket = MockWebSocket.instances[0];

    expect(proxyAgent).toHaveBeenCalledWith("wss://hub.test/daemon");
    expect(mockSocket.url).toBe("wss://hub.test/daemon");
    expect(mockSocket.options).toMatchObject({
      handshakeTimeout: 15_000,
      headers: {
        authorization: "Bearer daemon-credential",
        "x-paseo-daemon-id": "daemon-1",
        "x-paseo-session-protocol": "1",
      },
    });

    mockSocket.readyState = MockWebSocket.OPEN;
    mockSocket.emit("upgrade", { headers: { "x-paseo-session-protocol": "1" } });
    mockSocket.emit("open");
    expect(events.connected).toHaveBeenCalledWith(mockSocket, "session-v1");

    mockSocket.emit("close", 1000, Buffer.from("normal shutdown"));
    expect(events.closed).toHaveBeenCalledWith(1000, "normal shutdown");
    expect(mockSocket.pingCalls).toBe(0);

    mockSocket.emit("error", new Error("late socket error"));
    expect(events.failed).not.toHaveBeenCalled();
    expect(socket).toBe(mockSocket);
  });

  it("terminates a failed socket once and reports authentication responses without leaks", () => {
    const remote = new DirectHubRelationshipRemote();
    const events: HubSocketEvents = {
      connected: vi.fn(),
      rejected: vi.fn(),
      closed: vi.fn(),
      failed: vi.fn(),
    };
    remote.openSocket(
      {
        daemonId: "daemon-1",
        webSocketUrl: "wss://hub.test/daemon",
        credential: "daemon-credential",
      },
      events,
    );
    const mockSocket = MockWebSocket.instances[0];
    const response = { statusCode: 401, destroy: vi.fn() };

    mockSocket.emit("unexpected-response", {}, response);
    expect(events.rejected).toHaveBeenCalledWith(401);
    expect(events.closed).not.toHaveBeenCalled();
    expect(response.destroy).toHaveBeenCalledTimes(1);
    expect(mockSocket.terminateCalls).toBe(1);

    mockSocket.emit("error", new Error("after rejection"));
    expect(events.failed).not.toHaveBeenCalled();
    expect(mockSocket.terminateCalls).toBe(1);
  });
});
