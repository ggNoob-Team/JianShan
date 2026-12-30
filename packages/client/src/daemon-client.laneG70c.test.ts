import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";
import {
  DaemonClient,
  type DaemonTransport,
  type DaemonTransportFactory,
} from "./daemon-client.js";
import {
  encodeFileTransferFrame,
  FileTransferOpcode,
} from "@getpaseo/protocol/binary-frames/index";

type WireData = string | Uint8Array | ArrayBuffer;

interface MemoryAttempt {
  sent: WireData[];
  closeCalls: Array<{ code?: number; reason?: string }>;
  emitOpen(): void;
  emitClose(event?: unknown): void;
  emitError(event?: unknown): void;
  emitMessage(data: unknown): void;
}

function createMemoryTransportFactory(): {
  factory: DaemonTransportFactory;
  attempts: MemoryAttempt[];
} {
  const attempts: MemoryAttempt[] = [];
  const factory: DaemonTransportFactory = () => {
    const sent: WireData[] = [];
    const closeCalls: Array<{ code?: number; reason?: string }> = [];
    const opens = new Set<() => void>();
    const closes = new Set<(event?: unknown) => void>();
    const errors = new Set<(event?: unknown) => void>();
    const messages = new Set<(data: unknown, isBinary: boolean) => void>();
    const transport: DaemonTransport = {
      send: (data) => {
        sent.push(data);
      },
      close: (code, reason) => closeCalls.push({ code, reason }),
      onOpen: (handler) => {
        opens.add(handler);
        return () => opens.delete(handler);
      },
      onClose: (handler) => {
        closes.add(handler);
        return () => closes.delete(handler);
      },
      onError: (handler) => {
        errors.add(handler);
        return () => errors.delete(handler);
      },
      onMessage: (handler) => {
        messages.add(handler);
        return () => messages.delete(handler);
      },
    };
    const attempt: MemoryAttempt = {
      sent,
      closeCalls,
      emitOpen: () => {
        for (const handler of opens) handler();
      },
      emitClose: (event) => {
        for (const handler of closes) handler(event);
      },
      emitError: (event) => {
        for (const handler of errors) handler(event);
      },
      emitMessage: (data) => {
        const isBinary = typeof data !== "string";
        for (const handler of messages) handler(data, isBinary);
      },
    };
    attempts.push(attempt);
    return transport;
  };
  return { factory, attempts };
}

function sessionMessage(message: Record<string, unknown>): string {
  return JSON.stringify({ type: "session", message });
}

function serverInfoMessage(
  serverId: string,
  features: Record<string, boolean> = { ownedSubscriptions: true },
): string {
  return sessionMessage({
    type: "status",
    payload: {
      status: "server_info",
      serverId,
      hostname: null,
      version: "0.14.8",
      features,
    },
  });
}

function outboundFrames(attempt: MemoryAttempt): Array<Record<string, unknown>> {
  return attempt.sent
    .filter((data): data is string => typeof data === "string")
    .map((data) => z.record(z.string(), z.unknown()).parse(JSON.parse(data)));
}

function outboundMessage(attempt: MemoryAttempt, type: string): Record<string, unknown> {
  const frame = outboundFrames(attempt).find((entry) => {
    if (entry.type !== "session" || typeof entry.message !== "object" || entry.message === null) {
      return false;
    }
    return "type" in entry.message && entry.message.type === type;
  });
  if (!frame || typeof frame.message !== "object" || frame.message === null) {
    throw new Error(`Missing outbound session message ${type}`);
  }
  return z.record(z.string(), z.unknown()).parse(frame.message);
}

function respond(
  attempt: MemoryAttempt,
  type: string,
  requestId: string,
  payload: Record<string, unknown>,
): void {
  attempt.emitMessage(
    sessionMessage({
      type,
      payload: { ...payload, requestId },
    }),
  );
}

async function connectClient(
  memory: ReturnType<typeof createMemoryTransportFactory>,
  options: { reconnect?: { enabled?: boolean; baseDelayMs?: number; maxDelayMs?: number } } = {},
): Promise<{ client: DaemonClient; attempt: MemoryAttempt }> {
  const client = new DaemonClient({
    url: "ws://memory.test/ws",
    clientId: "lane-g70-client",
    reconnect: { enabled: false, ...options.reconnect },
    transportFactory: memory.factory,
  });
  clients.push(client);
  const connecting = client.connect();
  const attempt = memory.attempts[0];
  if (!attempt) throw new Error("transport was not created");
  attempt.emitOpen();
  attempt.emitMessage(serverInfoMessage("server-lane-g70"));
  await connecting;
  return { client, attempt };
}

const clients: DaemonClient[] = [];
afterEach(async () => {
  for (const client of clients.splice(0).toReversed()) await client.close();
  vi.useRealTimers();
});

test("workspace RPCs correlate responses and preserve request filters", async () => {
  const memory = createMemoryTransportFactory();
  const { client, attempt } = await connectClient(memory);

  const workspacesPromise = client.fetchWorkspaces({
    requestId: "workspace-request",
    filter: { query: "paseo" },
    page: { limit: 20 },
  });
  const workspaceRequest = outboundMessage(attempt, "fetch_workspaces_request");
  expect(workspaceRequest).toEqual({
    type: "fetch_workspaces_request",
    requestId: "workspace-request",
    filter: { query: "paseo" },
    page: { limit: 20 },
  });
  respond(attempt, "fetch_workspaces_response", "workspace-request", {
    entries: [],
    emptyProjects: [],
    pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
  });
  await expect(workspacesPromise).resolves.toEqual({
    requestId: "workspace-request",
    entries: [],
    emptyProjects: [],
    pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
  });

  const agentsPromise = client.fetchAgents({
    requestId: "agents-request",
    scope: "active",
    filter: { statuses: ["running"] },
    page: { limit: 10 },
  });
  const agentRequest = outboundMessage(attempt, "fetch_agents_request");
  expect(agentRequest).toEqual({
    type: "fetch_agents_request",
    requestId: "agents-request",
    scope: "active",
    filter: { statuses: ["running"] },
    page: { limit: 10 },
  });
  respond(attempt, "fetch_agents_response", "agents-request", {
    entries: [],
    pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
  });
  await expect(agentsPromise).resolves.toEqual({
    requestId: "agents-request",
    entries: [],
    pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
  });
});

test("file explorer RPCs handle directory, legacy text, and binary transfer responses", async () => {
  const memory = createMemoryTransportFactory();
  const { client, attempt } = await connectClient(memory);

  const directoryPromise = client.listDirectory("/repo", "/src", "directory-request");
  expect(outboundMessage(attempt, "file_explorer_request")).toEqual({
    type: "file_explorer_request",
    cwd: "/repo",
    path: "/src",
    mode: "list",
    requestId: "directory-request",
  });
  respond(attempt, "file_explorer_response", "directory-request", {
    cwd: "/repo",
    path: "/src",
    mode: "list",
    directory: {
      path: "/src",
      entries: [
        {
          name: "index.ts",
          path: "/src/index.ts",
          kind: "file",
          size: 12,
          modifiedAt: "2026-12-28T00:00:00.000Z",
        },
      ],
    },
    file: null,
    error: null,
  });
  await expect(directoryPromise).resolves.toEqual({
    path: "/src",
    entries: [
      {
        name: "index.ts",
        path: "/src/index.ts",
        kind: "file",
        size: 12,
        modifiedAt: "2026-12-28T00:00:00.000Z",
      },
    ],
  });

  const textPromise = client.readFile("/repo", "/README.md", "text-request");
  respond(attempt, "file_explorer_response", "text-request", {
    cwd: "/repo",
    path: "/README.md",
    mode: "file",
    directory: null,
    file: {
      path: "/README.md",
      kind: "text",
      encoding: "utf-8",
      content: "hello",
      mimeType: "text/plain",
      size: 5,
      modifiedAt: "2026-12-28T00:00:00.000Z",
      revision: "rev-text",
    },
    error: null,
  });
  await expect(textPromise).resolves.toEqual({
    bytes: new Uint8Array([104, 101, 108, 108, 111]),
    mime: "text/plain",
    size: 5,
    path: "/README.md",
    kind: "text",
    modifiedAt: "2026-12-28T00:00:00.000Z",
    revision: "rev-text",
  });

  const binaryPromise = client.readFile("/repo", "/image.bin", "binary-request");
  attempt.emitMessage(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileBegin,
      requestId: "binary-request",
      metadata: {
        mime: "application/octet-stream",
        size: 4,
        encoding: "binary",
        modifiedAt: "2026-12-28T00:00:00.000Z",
        revision: "rev-binary",
      },
    }),
  );
  attempt.emitMessage(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileChunk,
      requestId: "binary-request",
      payload: new Uint8Array([1, 2]),
    }),
  );
  attempt.emitMessage(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileChunk,
      requestId: "binary-request",
      payload: new Uint8Array([3, 4]),
    }),
  );
  attempt.emitMessage(
    encodeFileTransferFrame({ opcode: FileTransferOpcode.FileEnd, requestId: "binary-request" }),
  );
  await expect(binaryPromise).resolves.toEqual({
    bytes: new Uint8Array([1, 2, 3, 4]),
    mime: "application/octet-stream",
    size: 4,
    path: "/image.bin",
    kind: "binary",
    modifiedAt: "2026-12-28T00:00:00.000Z",
    revision: "rev-binary",
  });
});

test("file subscriptions restore on reconnect and release their server membership", async () => {
  vi.useFakeTimers();
  const memory = createMemoryTransportFactory();
  const { client, attempt } = await connectClient(memory, {
    reconnect: { enabled: true, baseDelayMs: 1, maxDelayMs: 1 },
  });
  const updates: string[] = [];
  const subscriptionPromise = client.subscribeFile(
    { cwd: "/repo", path: "/notes.txt" },
    (version) => updates.push(version.status),
  );
  const firstRequest = outboundMessage(attempt, "fs.file.subscribe.request");
  expect(firstRequest).toEqual({
    type: "fs.file.subscribe.request",
    cwd: "/repo",
    path: "/notes.txt",
    requestId: expect.any(String),
  });
  const firstRequestId = z.string().parse(firstRequest.requestId);
  respond(attempt, "fs.file.subscribe.response", firstRequestId, {
    subscriptionId: "file-sub-1",
    initial: {
      status: "ready",
      cwd: "/repo",
      path: "/notes.txt",
      size: 3,
      modifiedAt: "2026-12-28T00:00:00.000Z",
      revision: "rev-1",
      kind: "text",
      mimeType: "text/plain",
    },
  });
  const result = await subscriptionPromise;
  expect(result.initial.status).toBe("ready");
  if (result.initial.status !== "ready") throw new Error("Expected a ready file snapshot");
  expect(result.initial.revision).toBe("rev-1");
  expect(result.subscription.subscriptionId).toBe("file-sub-1");

  attempt.emitMessage(
    sessionMessage({
      type: "fs.file.update",
      payload: {
        subscriptionId: "file-sub-1",
        version: {
          status: "ready",
          cwd: "/repo",
          path: "/notes.txt",
          size: 4,
          modifiedAt: "2026-12-28T00:00:01.000Z",
          revision: "rev-2",
        },
      },
    }),
  );
  expect(updates).toEqual(["ready"]);

  attempt.emitClose({ code: 1006, reason: "temporary transport loss" });
  await vi.advanceTimersByTimeAsync(1);
  const replacement = memory.attempts[1];
  if (!replacement) throw new Error("reconnect transport was not created");
  replacement.emitOpen();
  replacement.emitMessage(serverInfoMessage("server-lane-g70-reconnected"));
  const restoreRequest = outboundMessage(replacement, "fs.file.subscribe.request");
  const restoreRequestId = z.string().parse(restoreRequest.requestId);
  respond(replacement, "fs.file.subscribe.response", restoreRequestId, {
    subscriptionId: "file-sub-2",
    initial: {
      status: "ready",
      cwd: "/repo",
      path: "/notes.txt",
      size: 5,
      modifiedAt: "2026-12-28T00:00:02.000Z",
      revision: "rev-3",
    },
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(result.subscription.subscriptionId).toBe("file-sub-2");
  expect(updates).toEqual(["ready", "ready"]);

  const releasing = result.unsubscribe();
  // release() waits for the restored observation request to settle before sending membership release.
  await vi.advanceTimersByTimeAsync(0);
  const releaseRequest = outboundMessage(replacement, "subscription.release.request");
  const releaseRequestId = z.string().parse(releaseRequest.requestId);
  expect(releaseRequest.subscriptionId).toBe("file-sub-2");
  respond(replacement, "subscription.release.response", releaseRequestId, {
    subscriptionId: "file-sub-2",
  });
  await releasing;
});

test("RPC errors and disconnects reject the specific request with actionable connection metadata", async () => {
  const memory = createMemoryTransportFactory();
  const { client, attempt } = await connectClient(memory);
  const pending = client.listDirectory("/repo", "/missing", "missing-request");
  attempt.emitMessage(
    sessionMessage({
      type: "rpc_error",
      payload: {
        requestId: "missing-request",
        requestType: "file_explorer_request",
        error: "permission denied",
        code: "forbidden",
      },
    }),
  );
  await expect(pending).rejects.toMatchObject({
    message: "permission denied requestType=file_explorer_request code=forbidden",
    userMessage: "permission denied",
    requestType: "file_explorer_request",
    code: "forbidden",
    requestId: "missing-request",
    serverId: "server-lane-g70",
  });

  const disconnected = client.fetchWorkspaces({ requestId: "disconnect-request" });
  attempt.emitError(new Error("socket failed"));
  await expect(disconnected).rejects.toMatchObject({
    message: "socket failed",
    code: "DAEMON_CONNECTION_LOST",
  });
  expect(client.getConnectionState().status).toBe("disconnected");
});
