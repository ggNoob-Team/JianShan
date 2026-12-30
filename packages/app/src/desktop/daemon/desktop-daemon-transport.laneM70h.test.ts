import { describe, expect, it, vi } from "vitest";
import {
  buildDesktopDaemonTransportUrl,
  createDesktopDaemonTransportFactory,
} from "./desktop-daemon-transport";
import { createFakeLocalDaemonTransportRpc } from "./test-local-daemon-transport-rpc";

const LOCAL_URL = "paseo+desktop://socket?path=%2Ftmp%2Fpaseo.sock";

async function openTransport() {
  const rpc = createFakeLocalDaemonTransportRpc();
  const factory = createDesktopDaemonTransportFactory(rpc);
  if (!factory) throw new Error("Expected desktop transport factory");
  const transport = factory({ url: LOCAL_URL });
  rpc.resolveListen(vi.fn());
  await Promise.resolve();
  const sessionId = rpc.openCalls[0]?.sessionId;
  if (!sessionId) throw new Error("Expected local transport session");
  rpc.emitEvent({ sessionId, kind: "open" });
  return { rpc, transport, sessionId };
}

describe("desktop daemon transport boundary flows", () => {
  it("forwards text and binary payloads only after the session opens", async () => {
    const rpc = createFakeLocalDaemonTransportRpc();
    const factory = createDesktopDaemonTransportFactory(rpc);
    if (!factory) throw new Error("Expected desktop transport factory");
    const transport = factory({ url: LOCAL_URL });

    transport.send("before-open");
    expect(rpc.recordedSends).toEqual([]);

    rpc.resolveListen(vi.fn());
    await Promise.resolve();
    const sessionId = rpc.openCalls[0]?.sessionId;
    if (!sessionId) throw new Error("Expected local transport session");
    rpc.emitEvent({ sessionId, kind: "open" });
    transport.send("hello");
    transport.send(new Uint8Array([0, 1, 255]));
    await Promise.resolve();

    expect(rpc.recordedSends).toEqual([
      { sessionId, text: "hello" },
      { sessionId, binaryBase64: "AAH/" },
    ]);
  });

  it("decodes text and binary events, ignores other sessions, and reports transport errors", async () => {
    const { rpc, transport, sessionId } = await openTransport();
    const messages: Array<{ data: unknown; isBinary: boolean }> = [];
    const errors: unknown[] = [];
    transport.onMessage((data, isBinary) => {
      messages.push({ data, isBinary });
    });
    transport.onError((error) => {
      errors.push(error);
    });

    rpc.emitEvent({ sessionId: "other-session", kind: "message", text: "ignored" });
    rpc.emitEvent({ sessionId, kind: "message", text: "hello" });
    rpc.emitEvent({ sessionId, kind: "message", binaryBase64: "AAH/" });
    rpc.emitEvent({ sessionId, kind: "error", error: "bridge failed" });

    expect(messages).toEqual([
      { data: "hello", isBinary: false },
      { data: new Uint8Array([0, 1, 255]), isBinary: true },
    ]);
    expect(errors).toEqual(["bridge failed"]);
  });

  it("closes once, removes event listeners, and ignores late events after disposal", async () => {
    const { rpc, transport, sessionId } = await openTransport();
    const closeEvents: unknown[] = [];
    const errors: unknown[] = [];
    transport.onClose((event) => closeEvents.push(event));
    transport.onError((error) => {
      errors.push(error);
    });

    transport.close();
    transport.close();
    rpc.emitEvent({ sessionId, kind: "close", reason: "late" });
    rpc.emitEvent({ sessionId, kind: "error", error: "late error" });

    expect(rpc.closedSessions).toEqual([sessionId]);
    expect(closeEvents).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("builds local socket and SSH targets with encoded boundaries", () => {
    expect(
      buildDesktopDaemonTransportUrl({
        transportType: "socket",
        transportPath: "/tmp/paseo lane.sock",
      }),
    ).toBe("paseo+desktop://socket?path=%2Ftmp%2Fpaseo+lane.sock");
    expect(
      buildDesktopDaemonTransportUrl({
        transportType: "ssh",
        host: "deploy@example.com",
        sshPort: 2222,
        daemonPort: 7777,
      }),
    ).toBe("paseo+desktop://ssh?host=deploy%40example.com&port=2222&daemonPort=7777");
  });
});
