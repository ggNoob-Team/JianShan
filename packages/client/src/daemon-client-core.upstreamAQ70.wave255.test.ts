import { afterEach, expect, test, vi } from "vitest";
import { DaemonClientCore, type DaemonTransport } from "./daemon-client-core.js";

function transportFixture() {
  const sent: Array<string | Uint8Array | ArrayBuffer> = [];
  let onMessage: (data: unknown) => void = () => {};
  let onOpen: () => void = () => {};
  let onClose: (event?: unknown) => void = () => {};
  const transport: DaemonTransport = {
    send(data) {
      sent.push(data);
      if (typeof data === "string" && JSON.parse(data).type === "ping")
        onMessage(JSON.stringify({ type: "pong" }));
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
    onClose(handler) {
      onClose = handler;
      return () => {};
    },
    onError: () => () => {},
  };
  return {
    transport,
    sent,
    open(features: Record<string, boolean> = {}) {
      onOpen();
      onMessage(
        JSON.stringify({
          type: "session",
          message: {
            type: "status",
            payload: {
              status: "server_info",
              serverId: "server-aq255",
              hostname: null,
              version: null,
              features,
            },
          },
        }),
      );
    },
    message(message: unknown) {
      onMessage(JSON.stringify({ type: "session", message }));
    },
    close(event?: unknown) {
      onClose(event);
    },
  };
}

const clients: DaemonClientCore[] = [];
afterEach(() => clients.splice(0).forEach((client) => client.close()));

test("uploadFileEntry reports progress through the remote window and cleans up after completion", async () => {
  const fixture = transportFixture();
  const client = new DaemonClientCore({
    url: "ws://memory",
    clientId: "aq255-window",
    reconnect: { enabled: false },
    transportFactory: () => fixture.transport,
  });
  clients.push(client);
  const connected = client.connect();
  fixture.open({ fsEntryUploadResume: true });
  await connected;
  const total = 9 * 1024 * 1024;
  const progress: number[] = [];
  const upload = client.uploadFileEntry({
    cwd: "/workspace",
    parentPath: ".",
    fileName: "large.bin",
    mimeType: "application/octet-stream",
    uploadId: "upload-aq255",
    chunkSize: 1024 * 1024,
    source: { size: total, readChunk: async (_offset, length) => new Uint8Array(length) },
    onProgress: (bytes) => progress.push(bytes),
  });
  await vi.waitFor(() =>
    expect(
      fixture.sent.some(
        (item) => typeof item === "string" && item.includes("fs.entry.upload.status.request"),
      ),
    ).toBe(true),
  );
  const status = fixture.sent
    .filter((item): item is string => typeof item === "string")
    .map((item) => JSON.parse(item))
    .find((frame) => frame.message?.type === "fs.entry.upload.status.request");
  fixture.message({
    type: "fs.entry.upload.status.response",
    payload: {
      cwd: "/workspace",
      parentPath: ".",
      uploadId: "upload-aq255",
      receivedBytes: total,
      exists: true,
      error: null,
      requestId: status?.message.requestId,
    },
  });
  await vi.waitFor(() =>
    expect(
      fixture.sent.some(
        (item) => typeof item === "string" && item.includes("fs.entry.upload.request"),
      ),
    ).toBe(true),
  );
  const request = fixture.sent
    .filter((item): item is string => typeof item === "string")
    .map((item) => JSON.parse(item))
    .find((frame) => frame.message?.type === "fs.entry.upload.request");
  fixture.message({
    type: "fs.entry.upload.response",
    payload: {
      cwd: "/workspace",
      parentPath: ".",
      path: "large.bin",
      success: true,
      alreadyExists: false,
      error: null,
      requestId: request?.message.requestId,
    },
  });
  await expect(upload).resolves.toMatchObject({ success: true });
  expect(progress.at(-1)).toBe(total);
});

test("cancels an upload when the client closes during chunk production", async () => {
  const fixture = transportFixture();
  const client = new DaemonClientCore({
    url: "ws://memory",
    clientId: "aq255-cancel",
    reconnect: { enabled: false },
    transportFactory: () => fixture.transport,
  });
  clients.push(client);
  const connected = client.connect();
  fixture.open({ fsEntryUploadResume: true });
  await connected;
  const upload = client.uploadFileEntry({
    cwd: "/workspace",
    parentPath: ".",
    fileName: "cancel.bin",
    mimeType: "application/octet-stream",
    uploadId: "cancel-upload",
    chunkSize: 2,
    source: {
      size: 4,
      readChunk: async () => {
        await client.close();
        return new Uint8Array(2);
      },
    },
  });
  await expect(upload).rejects.toThrow(/disposed|closed|Connection changed|not connected/);
  expect(client.getConnectionState().status).toBe("disposed");
});
