import nacl from "tweetnacl";
import { describe, expect, it } from "vitest";
import * as relay from "./index.js";
import type { ConnectionRole, RelaySessionAttachment } from "./index.js";
import type { Transport, TransportMessage } from "./e2ee.js";

const serverRole: ConnectionRole = "server";
const clientRole: ConnectionRole = "client";

const serverAttachment = {
  serverId: "server-fixture",
  role: serverRole,
  version: "2",
  connectionId: "connection-fixture",
  createdAt: 1_700_000_000_000,
} satisfies RelaySessionAttachment;

const clientAttachment = {
  serverId: "server-fixture",
  role: clientRole,
  createdAt: 1_700_000_001_000,
} satisfies RelaySessionAttachment;

function createTransportPair(): [Transport, Transport] {
  let left: Transport;
  let right: Transport;
  const makeTransport = (getPeer: () => Transport): Transport => ({
    send(data) {
      const peer = getPeer();
      const message: TransportMessage = { data, isBinary: data instanceof ArrayBuffer };
      queueMicrotask(() => peer.onmessage?.(message));
    },
    close() {},
    onmessage: null,
    onclose: null,
    onerror: null,
  });

  left = makeTransport(() => right);
  right = makeTransport(() => left);
  return [left, right];
}

describe("relay index and connection types", () => {
  it("accepts the public relay session attachment shapes", () => {
    expect(serverAttachment.role).toBe("server");
    expect(clientAttachment.role).toBe("client");
    expect(serverAttachment.version).toBe("2");
    expect("connectionId" in clientAttachment).toBe(false);
  });

  it("establishes an encrypted channel through the public entrypoint", async () => {
    const [daemonTransport, clientTransport] = createTransportPair();
    const daemonKeyPair = nacl.box.keyPair.fromSecretKey(
      Uint8Array.from({ length: 32 }, (_, index) => index + 1),
    );
    const receivedByDaemon: string[] = [];
    let clientOpenedResolve!: () => void;
    const clientOpened = new Promise<void>((resolve) => {
      clientOpenedResolve = resolve;
    });

    const daemonPromise = relay.createDaemonChannel(daemonTransport, daemonKeyPair, {
      onmessage: (message) => {
        if (typeof message === "string") receivedByDaemon.push(message);
      },
    });
    const client = await relay.createClientChannel(
      clientTransport,
      relay.exportPublicKey(daemonKeyPair.publicKey),
      { onopen: clientOpenedResolve },
    );
    const daemon = await daemonPromise;
    await clientOpened;

    expect(client.isOpen()).toBe(true);
    expect(daemon.isOpen()).toBe(true);
    await client.send("index entrypoint message");
    await Promise.resolve();
    expect(receivedByDaemon).toEqual(["index entrypoint message"]);
  });
});
