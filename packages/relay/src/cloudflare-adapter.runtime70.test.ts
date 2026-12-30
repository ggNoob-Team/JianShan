import { afterEach, describe, expect, it, vi } from "vitest";
import relayWorker, { RelayDurableObject } from "./cloudflare-adapter.js";
import { createCutoverProxy } from "./cutover-proxy.js";

type RelayEnvArg = Parameters<typeof relayWorker.fetch>[1];

interface MockSocket extends WebSocket {
  send(data: string | ArrayBufferLike | Blob | ArrayBufferView<ArrayBufferLike>): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}

class FakeWebSocket extends EventTarget implements MockSocket {
  binaryType: BinaryType = "blob";
  readonly bufferedAmount = 0;
  readonly extensions = "";
  onclose: ((this: WebSocket, event: CloseEvent) => unknown) | null = null;
  onerror: ((this: WebSocket, event: Event) => unknown) | null = null;
  onmessage: ((this: WebSocket, event: MessageEvent) => unknown) | null = null;
  onopen: ((this: WebSocket, event: Event) => unknown) | null = null;
  readonly protocol = "";
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readyState: WebSocket["readyState"] = 1;
  readonly url = "ws://relay.test/mock";
  private storedAttachment: unknown;
  readonly send =
    vi.fn<(data: string | ArrayBufferLike | Blob | ArrayBufferView<ArrayBufferLike>) => void>();
  readonly close = vi.fn<(code?: number, reason?: string) => void>();
  readonly serializeAttachment = vi.fn((value: unknown): void => {
    this.storedAttachment = value;
  });
  readonly deserializeAttachment = vi.fn(() => this.storedAttachment);

  constructor(attachment: unknown = null) {
    super();
    this.storedAttachment = attachment;
  }
}

function socket(attachment: unknown = null): MockSocket {
  return new FakeWebSocket(attachment);
}

function state() {
  const byTag = new Map<string, WebSocket[]>();
  const acceptWebSocket = vi.fn((ws: WebSocket, tags: string[] = []): void => {
    for (const tag of tags) byTag.set(tag, [...(byTag.get(tag) ?? []), ws]);
  });
  const getWebSockets = vi.fn((tag?: string): WebSocket[] => {
    if (tag) return byTag.get(tag) ?? [];
    return [...byTag.values()].flat();
  });
  const value = { acceptWebSocket, getWebSockets };
  return {
    value,
    set(tag: string, sockets: WebSocket[]) {
      byTag.set(tag, sockets);
    },
  };
}

async function withPair(run: (client: MockSocket, server: MockSocket) => Promise<void> | void) {
  const client = socket();
  const server = socket();
  class Pair {
    [index: number]: WebSocket;
    constructor() {
      this[0] = client;
      this[1] = server;
    }
  }
  const previousPair = Reflect.get(globalThis, "WebSocketPair");
  const previousResponse = globalThis.Response;
  class CloudflareResponse extends previousResponse {
    webSocket?: WebSocket;

    constructor(body?: BodyInit | null, init?: ResponseInit & { webSocket?: WebSocket }) {
      super(body, init?.status === 101 ? { ...init, status: 200 } : init);
      this.webSocket = init?.webSocket;
    }
  }
  Reflect.set(globalThis, "WebSocketPair", Pair);
  Reflect.set(globalThis, "Response", CloudflareResponse);
  try {
    await run(client, server);
  } finally {
    if (previousPair === undefined) Reflect.deleteProperty(globalThis, "WebSocketPair");
    else Reflect.set(globalThis, "WebSocketPair", previousPair);
    Reflect.set(globalThis, "Response", previousResponse);
  }
}

async function invokeUpgrade(relay: RelayDurableObject, upgradeRequest: Request): Promise<void> {
  await relay.fetch(upgradeRequest);
}

function request(query: string, upgrade = true): Request {
  return new Request(`https://relay.test/ws?${query}`, {
    headers: upgrade ? { Upgrade: "websocket" } : {},
  });
}

describe("relay Durable Object runtime behavior", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("returns explicit worker health, 404, and parameter errors", async () => {
    const idFromName = vi.fn<RelayEnvArg["RELAY"]["idFromName"]>(() => ({
      toString: () => "id",
    }));
    const get = vi.fn<RelayEnvArg["RELAY"]["get"]>(() => ({
      fetch: async () => new Response("unused"),
    }));
    const env: RelayEnvArg = { RELAY: { idFromName, get } };

    const health = await relayWorker.fetch(new Request("https://relay.test/health"), env);
    expect(health.status).toBe(200);
    expect(health.headers.get("Content-Type")).toBe("application/json");
    await expect(health.json()).resolves.toEqual({ status: "ok" });

    const missingServer = await relayWorker.fetch(new Request("https://relay.test/ws?v=2"), env);
    expect(missingServer.status).toBe(400);
    await expect(missingServer.text()).resolves.toBe("Missing serverId parameter");

    const notFound = await relayWorker.fetch(new Request("https://relay.test/other"), env);
    expect(notFound.status).toBe(404);
    await expect(notFound.text()).resolves.toBe("Not found");
    expect(idFromName).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it("validates Durable Object role, server, version, and websocket upgrade", async () => {
    const { value } = state();
    const relay = new RelayDurableObject(value);

    const cases: Array<[string, string]> = [
      ["serverId=srv&v=2", "Missing or invalid role parameter"],
      ["role=unknown&serverId=srv&v=2", "Missing or invalid role parameter"],
      ["role=server&v=2", "Missing serverId parameter"],
      ["role=server&serverId=srv&v=3", "Invalid v parameter (expected 1 or 2)"],
    ];
    for (const [query, body] of cases) {
      const response = await relay.fetch(request(query));
      expect(response.status).toBe(400);
      await expect(response.text()).resolves.toBe(body);
    }

    const response = await relay.fetch(request("role=server&serverId=srv&v=2", false));
    expect(response.status).toBe(426);
    await expect(response.text()).resolves.toBe("Expected WebSocket upgrade");
  });

  it("registers a v2 control socket and sends the current connection sync", async () => {
    const connected = socket({
      version: "2",
      role: "client",
      connectionId: "conn_existing",
      serverId: "srv",
      createdAt: 1,
    });
    const { value, set } = state();
    set("client", [connected]);

    await withPair(async (_client, server) => {
      const relay = new RelayDurableObject(value);
      await invokeUpgrade(relay, request("role=server&serverId=srv&v=2"));

      expect(value.acceptWebSocket).toHaveBeenCalledWith(server, ["server-control"]);
      expect(server.deserializeAttachment()).toEqual({
        serverId: "srv",
        role: "server",
        version: "2",
        connectionId: null,
        createdAt: expect.any(Number),
      });
      expect(server.send).toHaveBeenCalledWith(
        JSON.stringify({ type: "sync", connectionIds: ["conn_existing"] }),
      );
    });
  });

  it("buffers client text until server data attaches, then flushes in order", async () => {
    const connectionId = "conn_buffered";
    const client = socket({ version: "2", role: "client", connectionId, serverId: "srv" });
    const { value, set } = state();
    set(`client:${connectionId}`, [client]);
    set(`server:${connectionId}`, []);
    const relay = new RelayDurableObject(value);

    relay.webSocketMessage(client, "first");
    relay.webSocketMessage(client, "second");
    expect(client.send).not.toHaveBeenCalled();

    await withPair(async (_client, server) => {
      set(`server:${connectionId}`, [server]);
      await invokeUpgrade(
        relay,
        request(`role=server&serverId=srv&connectionId=${connectionId}&v=2`),
      );
      expect(server.send).toHaveBeenNthCalledWith(1, "first");
      expect(server.send).toHaveBeenNthCalledWith(2, "second");
    });
  });

  it("keeps only the newest 200 queued text frames", async () => {
    const connectionId = "conn_queue_limit";
    const client = socket({ version: "2", role: "client", connectionId, serverId: "srv" });
    const { value, set } = state();
    set(`client:${connectionId}`, [client]);
    set(`server:${connectionId}`, []);
    const relay = new RelayDurableObject(value);

    for (let index = 0; index < 205; index += 1) {
      relay.webSocketMessage(client, `frame-${index}`);
    }

    await withPair(async (_client, server) => {
      set(`server:${connectionId}`, [server]);
      await invokeUpgrade(
        relay,
        request(`role=server&serverId=srv&connectionId=${connectionId}&v=2`),
      );
      expect(server.send).toHaveBeenCalledTimes(200);
      expect(server.send).toHaveBeenNthCalledWith(1, "frame-5");
      expect(server.send).toHaveBeenLastCalledWith("frame-204");
    });
  });

  it("forwards legacy, client, and server messages and answers legacy keepalive", () => {
    const legacyServer = socket({ version: "1", role: "server", serverId: "srv" });
    const legacyClient = socket({ version: "1", role: "client", serverId: "srv" });
    const v2Client = socket({ version: "2", role: "client", connectionId: "c1" });
    const v2Server = socket({ version: "2", role: "server", connectionId: "c1" });
    const { value, set } = state();
    set("server", [legacyServer]);
    set("client", [legacyClient]);
    set("server:c1", [v2Server]);
    set("client:c1", [v2Client]);
    const relay = new RelayDurableObject(value);

    relay.webSocketMessage(legacyServer, "legacy-to-client");
    expect(legacyClient.send).toHaveBeenCalledWith("legacy-to-client");
    relay.webSocketMessage(legacyClient, "legacy-to-server");
    expect(legacyServer.send).toHaveBeenCalledWith("legacy-to-server");

    relay.webSocketMessage(v2Client, "client-to-server");
    expect(v2Server.send).toHaveBeenCalledWith("client-to-server");
    relay.webSocketMessage(v2Server, "server-to-client");
    expect(v2Client.send).toHaveBeenCalledWith("server-to-client");

    const control = socket({ version: "2", role: "server", serverId: "srv" });
    relay.webSocketMessage(control, JSON.stringify({ type: "ping" }));
    expect(control.send).toHaveBeenCalledWith(
      expect.stringMatching(/^\{"type":"pong","ts":\d+\}$/),
    );
    relay.webSocketMessage(control, "not-json");
    expect(control.send).toHaveBeenCalledTimes(1);
  });

  it("cleans up the final client and closes clients when server data drops", () => {
    const connectionId = "c-close";
    const client = socket({ version: "2", role: "client", connectionId, serverId: "srv" });
    const serverData = socket();
    const control = socket();
    const { value, set } = state();
    set(`client:${connectionId}`, [client]);
    set(`server:${connectionId}`, [serverData]);
    set("server-control", [control]);
    const relay = new RelayDurableObject(value);

    relay.webSocketClose(client, 1000, "done", true);
    expect(serverData.close).toHaveBeenCalledWith(1001, "Client disconnected");
    expect(control.send).toHaveBeenCalledWith(
      JSON.stringify({ type: "disconnected", connectionId }),
    );

    const server = socket({ version: "2", role: "server", connectionId, serverId: "srv" });
    set(`client:${connectionId}`, [client]);
    relay.webSocketClose(server, 1006, "lost", false);
    expect(client.close).toHaveBeenCalledWith(1012, "Server disconnected");
  });

  it("closes an unresponsive control socket after the two deterministic nudges", async () => {
    vi.useFakeTimers();
    const connectionId = "c-nudge";
    const control = socket();
    const { value, set } = state();
    set("server-control", [control]);
    const relay = new RelayDurableObject(value);

    await withPair(async () => {
      await invokeUpgrade(
        relay,
        request(`role=client&serverId=srv&connectionId=${connectionId}&v=2`),
      );
    });
    vi.advanceTimersByTime(10_000);
    expect(control.send).toHaveBeenCalledWith(expect.stringContaining('"type":"sync"'));
    vi.advanceTimersByTime(5_000);
    expect(control.close).toHaveBeenCalledWith(1011, "Control unresponsive");
  });
});

describe("relay worker cutover proxy", () => {
  afterEach(() => vi.restoreAllMocks());

  it("preserves the path and query while replacing only the upstream origin", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("proxied"));
    const proxy = createCutoverProxy("https://upstream.example/base");
    const response = await proxy.fetch(new Request("http://relay.example/ws?role=client&v=2"));

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const upstreamRequest = fetchMock.mock.calls[0]?.[0];
    expect(upstreamRequest).toBeInstanceOf(Request);
    expect((upstreamRequest as Request).url).toBe("https://upstream.example/ws?role=client&v=2");
  });
});
