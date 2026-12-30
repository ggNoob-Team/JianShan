import { expect, it, vi } from "vitest";
import { exportPublicKey, generateKeyPair } from "./crypto.js";
import { openClientSecureChannel, openDaemonSecureChannel } from "./secure-channel.js";
import { createLink } from "./test-support/test-links.js";

async function openPair(events?: { onClientClose?: () => void }) {
  const link = createLink();
  const keyPair = generateKeyPair();
  const daemonPromise = openDaemonSecureChannel(link.daemon, { daemonKeyPair: keyPair });
  let opened!: () => void;
  const openedPromise = new Promise<void>((resolve) => {
    opened = resolve;
  });
  const client = await openClientSecureChannel(link.client, {
    daemonPublicKeyB64: exportPublicKey(keyPair.publicKey),
    events: { onopen: opened, onclose: events?.onClientClose },
  });
  const daemon = await daemonPromise;
  await openedPromise;
  return { link, client, daemon };
}

it("closes an open protected channel and rejects subsequent sends without touching crypto state", async () => {
  const pair = await openPair();
  expect(pair.client.isOpen()).toBe(true);
  pair.client.close(4000, "test close");

  expect(pair.client.isOpen()).toBe(false);
  expect(pair.link.client.close).toHaveBeenCalledWith(4000, "test close");
  await expect(pair.client.send("after close")).rejects.toThrow("Channel not open");
  pair.client.close(4001, "second close");
  expect(pair.link.client.close).toHaveBeenCalledTimes(2);
});

it("propagates a remote transport close once and releases the secure channel", async () => {
  const onClientClose = vi.fn();
  const pair = await openPair({ onClientClose });
  pair.link.client.onclose?.(1001, "remote gone");

  expect(onClientClose).toHaveBeenCalledTimes(1);
  expect(pair.client.isOpen()).toBe(false);
  await expect(pair.client.send(new Uint8Array([1, 2, 3]).buffer)).rejects.toThrow(
    "Channel not open",
  );
});
