import { afterEach, expect, test } from "vitest";
import { z } from "zod";
import { createPaseoClient } from "./index.js";

type Wire = string | Uint8Array | ArrayBuffer;
class MemoryWebSocket {
  static instances: MemoryWebSocket[] = [];
  readyState = 1;
  sent: Wire[] = [];
  onopen: ((event?: unknown) => void) | null = null;
  onmessage: ((event?: unknown) => void) | null = null;
  onclose: ((event?: unknown) => void) | null = null;
  onerror: ((event?: unknown) => void) | null = null;
  constructor(readonly url: string) {
    MemoryWebSocket.instances.push(this);
  }
  send(data: Wire): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
  }
  open(): void {
    this.onopen?.();
  }
  message(data: string): void {
    this.onmessage?.({ data });
  }
}
function session(message: Record<string, unknown>): string {
  return JSON.stringify({ type: "session", message });
}
function lastMessage(ws: MemoryWebSocket): Record<string, unknown> {
  const raw = ws.sent.at(-1);
  if (typeof raw !== "string") throw new Error("Expected text frame");
  const frame = z.record(z.string(), z.unknown()).parse(JSON.parse(raw));
  if (!frame.message || typeof frame.message !== "object")
    throw new Error("Expected session message");
  return z.record(z.string(), z.unknown()).parse(frame.message);
}
const clients: Array<{ close(): Promise<void> }> = [];
const originalWebSocket = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");
afterEach(async () => {
  for (const client of clients.splice(0).toReversed()) await client.close();
  MemoryWebSocket.instances.length = 0;
  if (originalWebSocket) Object.defineProperty(globalThis, "WebSocket", originalWebSocket);
  else Reflect.deleteProperty(globalThis, "WebSocket");
});

test("manager-host scope reuses the connected daemon and disposes only its child API", async () => {
  Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: MemoryWebSocket });
  const client = createPaseoClient({
    url: "ws://lane-g70i-index.test",
    reconnect: { enabled: false },
  });
  clients.push(client);
  const connecting = client.connect();
  const ws = MemoryWebSocket.instances[0];
  if (!ws) throw new Error("Missing WebSocket");
  ws.open();
  ws.message(
    session({
      type: "status",
      payload: {
        status: "server_info",
        serverId: "manager-lane-g70i",
        hostname: null,
        version: "0.14.8",
        features: { connectedHosts: true, ownedSubscriptions: true },
      },
    }),
  );
  await connecting;

  const child = await client.hosts.client("manager-lane-g70i");
  await child.dispose();
  await expect(child.agents.list({ subscribe: {} })).rejects.toThrow("Paseo API is disposed");

  const listed = client.hosts.list();
  const request = lastMessage(ws);
  expect(request).toMatchObject({ type: "hosts.list.request" });
  ws.message(
    session({
      type: "hosts.list.response",
      payload: {
        requestId: request.requestId,
        directory: {
          self: { serverId: "manager-lane-g70i", label: "Manager" },
          hosts: [],
          current: { serverId: "manager-lane-g70i", registrationId: null, label: "Manager" },
        },
      },
    }),
  );
  await expect(listed).resolves.toMatchObject({
    self: { serverId: "manager-lane-g70i" },
    hosts: [],
  });
});
