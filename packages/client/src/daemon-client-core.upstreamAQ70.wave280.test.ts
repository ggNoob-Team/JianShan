import { afterEach, expect, test, vi } from "vitest";
import { DaemonClientCore, type DaemonTransport } from "./daemon-client-core.js";

function memoryTransport() {
  const sent: Array<string | Uint8Array | ArrayBuffer> = [];
  let onMessage: (data: unknown) => void = () => {};
  let onOpen: () => void = () => {};
  const transport: DaemonTransport = {
    send(data) {
      sent.push(data);
    },
    close: () => {},
    onMessage(handler) {
      onMessage = (data) => handler(data, typeof data !== "string");
      return () => {};
    },
    onOpen(handler) {
      onOpen = handler;
      return () => {};
    },
    onClose: () => () => {},
    onError: () => () => {},
  };
  return {
    transport,
    sent,
    open() {
      onOpen();
      onMessage(
        JSON.stringify({
          type: "session",
          message: {
            type: "status",
            payload: {
              status: "server_info",
              serverId: "aq280",
              hostname: null,
              version: null,
              features: { fsEntryUploadResume: true },
            },
          },
        }),
      );
    },
    message(message: unknown) {
      onMessage(JSON.stringify({ type: "session", message }));
    },
  };
}

const clients: DaemonClientCore[] = [];
afterEach(() =>
  clients.splice(0).forEach((client) => {
    void client.close().catch(() => undefined);
  }),
);

async function connectedClient() {
  const fixture = memoryTransport();
  const client = new DaemonClientCore({
    url: "ws://memory",
    clientId: "aq280",
    reconnect: { enabled: false },
    transportFactory: () => fixture.transport,
  });
  clients.push(client);
  const connected = client.connect();
  fixture.open();
  await connected;
  return { client, fixture };
}

test("surfaces an explicit remote upload-status error through the public API", async () => {
  const { client, fixture } = await connectedClient();
  const statusPromise = client.requestFileEntryUploadStatus({
    cwd: "/workspace",
    parentPath: ".",
    fileName: "error.bin",
    uploadId: "status-error",
    timeout: 1000,
  });
  await vi.waitFor(() =>
    expect(
      fixture.sent.some(
        (item) =>
          typeof item === "string" &&
          JSON.parse(item).message?.type === "fs.entry.upload.status.request",
      ),
    ).toBe(true),
  );
  const request = fixture.sent
    .filter((item): item is string => typeof item === "string")
    .map((item) => JSON.parse(item))
    .findLast((frame) => frame.message?.type === "fs.entry.upload.status.request");
  fixture.message({
    type: "fs.entry.upload.status.response",
    payload: {
      cwd: "/workspace",
      parentPath: ".",
      uploadId: "status-error",
      receivedBytes: 0,
      exists: false,
      error: "remote status failed",
      requestId: request?.message.requestId,
    },
  });
  await expect(statusPromise).resolves.toMatchObject({
    error: "remote status failed",
    receivedBytes: 0,
  });
});
