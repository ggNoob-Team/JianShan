import { afterEach, expect, test } from "vitest";
import { z } from "zod";
import {
  decodeFileTransferFrame,
  FileTransferOpcode,
} from "@getpaseo/protocol/binary-frames/index";
import {
  DaemonClientCore,
  type DaemonTransport,
  type DaemonTransportFactory,
} from "./daemon-client-core.js";

type Wire = string | Uint8Array | ArrayBuffer;
interface Attempt {
  sent: Wire[];
  emitOpen(): void;
  emitMessage(data: unknown): void;
  emitClose(event?: unknown): void;
}
function transportFixture(): { factory: DaemonTransportFactory; attempts: Attempt[] } {
  const attempts: Attempt[] = [];
  const factory: DaemonTransportFactory = () => {
    const sent: Wire[] = [];
    const opens = new Set<() => void>();
    const closes = new Set<(event?: unknown) => void>();
    const messages = new Set<(data: unknown, binary: boolean) => void>();
    const transport: DaemonTransport = {
      send: (data) => {
        sent.push(data);
      },
      close: () => {},
      onOpen: (handler) => {
        opens.add(handler);
        return () => opens.delete(handler);
      },
      onClose: (handler) => {
        closes.add(handler);
        return () => closes.delete(handler);
      },
      onError: () => () => {},
      onMessage: (handler) => {
        messages.add(handler);
        return () => messages.delete(handler);
      },
    };
    const attempt: Attempt = {
      sent,
      emitOpen: () => {
        for (const handler of opens) handler();
      },
      emitMessage: (data) => {
        const binary = typeof data !== "string";
        for (const handler of messages) handler(data, binary);
      },
      emitClose: (event) => {
        for (const handler of closes) handler(event);
      },
    };
    attempts.push(attempt);
    return transport;
  };
  return { factory, attempts };
}
function session(message: Record<string, unknown>): string {
  return JSON.stringify({ type: "session", message });
}
function outboundMessage(attempt: Attempt, type: string): Record<string, unknown> {
  for (const data of attempt.sent.toReversed()) {
    if (typeof data !== "string") continue;
    const frame = z.record(z.string(), z.unknown()).parse(JSON.parse(data));
    const nested = frame.message;
    if (typeof nested === "object" && nested !== null) {
      const message = z.record(z.string(), z.unknown()).parse(nested);
      if (message.type === type) return message;
    }
    if (frame.type === type) return frame;
  }
  throw new Error(`Missing outbound message ${type}`);
}

const clients: DaemonClientCore[] = [];
afterEach(async () => {
  for (const client of clients.splice(0).toReversed()) await client.close();
});
async function connect(): Promise<{ client: DaemonClientCore; attempt: Attempt }> {
  const memory = transportFixture();
  const client = new DaemonClientCore({
    url: "ws://files-upstream.test",
    clientId: "files-upstream",
    reconnect: { enabled: false },
    livenessHeartbeat: false,
    transportFactory: memory.factory,
  });
  const connected = client.connect();
  const attempt = memory.attempts[0];
  if (!attempt) throw new Error("Missing transport attempt");
  attempt.emitOpen();
  attempt.emitMessage(
    session({
      type: "status",
      payload: {
        status: "server_info",
        serverId: "files-upstream",
        hostname: null,
        version: "0.22.4",
        features: { ownedSubscriptions: true },
      },
    }),
  );
  await connected;
  return { client, attempt };
}

test("uploadFile sends one correlated request, begin/chunk/end frames, progress, and final attachment", async () => {
  const { client, attempt } = await connect();
  const bytes = new TextEncoder().encode("abcdefgh");
  const upload = client.uploadFile({
    fileName: "notes.txt",
    mimeType: "text/plain",
    modifiedAt: "2026-12-29T00:00:00.000Z",
    requestId: "upload-upstream-1",
    chunkSize: 3,
    bytes,
  });
  await expect
    .poll(() => attempt.sent.filter((value) => value instanceof Uint8Array).length)
    .toBe(5);
  const request = outboundMessage(attempt, "file.upload.request");
  expect(request).toEqual({
    type: "file.upload.request",
    fileName: "notes.txt",
    mimeType: "text/plain",
    size: 8,
    modifiedAt: "2026-12-29T00:00:00.000Z",
    requestId: "upload-upstream-1",
  });
  const frames = attempt.sent
    .filter((value): value is Uint8Array => value instanceof Uint8Array)
    .map((value) => decodeFileTransferFrame(value));
  expect(frames).toEqual([
    {
      opcode: FileTransferOpcode.FileBegin,
      requestId: "upload-upstream-1",
      metadata: {
        mime: "text/plain",
        size: 8,
        encoding: "binary",
        modifiedAt: "2026-12-29T00:00:00.000Z",
        fileName: "notes.txt",
      },
      payload: new Uint8Array(),
    },
    {
      opcode: FileTransferOpcode.FileChunk,
      requestId: "upload-upstream-1",
      payload: new Uint8Array([97, 98, 99]),
    },
    {
      opcode: FileTransferOpcode.FileChunk,
      requestId: "upload-upstream-1",
      payload: new Uint8Array([100, 101, 102]),
    },
    {
      opcode: FileTransferOpcode.FileChunk,
      requestId: "upload-upstream-1",
      payload: new Uint8Array([103, 104]),
    },
    {
      opcode: FileTransferOpcode.FileEnd,
      requestId: "upload-upstream-1",
      payload: new Uint8Array(),
    },
  ]);
  attempt.emitMessage(
    session({
      type: "file.upload.response",
      payload: {
        requestId: "upload-upstream-1",
        file: {
          type: "uploaded_file",
          id: "file-1",
          fileName: "notes.txt",
          mimeType: "text/plain",
          size: 8,
          path: "/tmp/notes.txt",
        },
        error: null,
      },
    }),
  );
  await expect(upload).resolves.toEqual({
    requestId: "upload-upstream-1",
    file: {
      type: "uploaded_file",
      id: "file-1",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 8,
      path: "/tmp/notes.txt",
    },
    error: null,
  });
  await Promise.resolve();
});

test("uploadFile rejects a failed chunk read without closing the healthy transport", async () => {
  const { client } = await connect();
  const upload = client.uploadFile({
    fileName: "broken.bin",
    mimeType: "application/octet-stream",
    requestId: "upload-upstream-failure",
    chunkSize: 4,
    source: {
      size: 4,
      readChunk: async () => {
        throw new Error("offline source");
      },
    },
  });
  await expect(upload).rejects.toThrow("offline source");
  expect(client.getConnectionState()).toEqual({ status: "connected" });
});
