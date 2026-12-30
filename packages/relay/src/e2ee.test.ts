import nacl from "tweetnacl";
import { describe, expect, it } from "vitest";
import * as e2ee from "./e2ee.js";
import type { Transport, TransportMessage } from "./e2ee.js";

const DAEMON_SECRET_KEY = Uint8Array.from({ length: 32 }, (_, index) => index + 1);

function fixedDaemonKeyPair() {
  return nacl.box.keyPair.fromSecretKey(DAEMON_SECRET_KEY);
}

function createTransportPair(): [Transport, Transport] {
  let left: Transport;
  let right: Transport;
  const makeTransport = (getPeer: () => Transport): Transport => ({
    send(data) {
      const peer = getPeer();
      const message: TransportMessage = {
        data,
        isBinary: data instanceof ArrayBuffer,
      };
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

describe("e2ee entrypoint", () => {
  it("re-exports key serialization helpers that interoperate with each other", () => {
    const keyPair = fixedDaemonKeyPair();
    const publicKey = e2ee.importPublicKey(e2ee.exportPublicKey(keyPair.publicKey));
    const secretKey = e2ee.importSecretKey(e2ee.exportSecretKey(keyPair.secretKey));

    expect(publicKey).toEqual(keyPair.publicKey);
    expect(secretKey).toEqual(keyPair.secretKey);
  });

  it("establishes a real encrypted channel through the e2ee entrypoint", async () => {
    const [daemonTransport, clientTransport] = createTransportPair();
    const daemonKeyPair = fixedDaemonKeyPair();
    const receivedByDaemon: Array<string | ArrayBuffer> = [];
    let clientOpenedResolve: (() => void) | undefined;
    const clientOpened = new Promise<void>((resolve) => {
      clientOpenedResolve = resolve;
    });

    const daemonPromise = e2ee.createDaemonChannel(daemonTransport, daemonKeyPair, {
      onmessage: (message) => receivedByDaemon.push(message),
    });
    const client = await e2ee.createClientChannel(
      clientTransport,
      e2ee.exportPublicKey(daemonKeyPair.publicKey),
      { onopen: () => clientOpenedResolve?.() },
    );
    const daemon = await daemonPromise;
    await clientOpened;

    expect(client.isOpen()).toBe(true);
    expect(daemon.isOpen()).toBe(true);

    await client.send("entrypoint message");
    await Promise.resolve();

    expect(receivedByDaemon).toEqual(["entrypoint message"]);
  });
});
