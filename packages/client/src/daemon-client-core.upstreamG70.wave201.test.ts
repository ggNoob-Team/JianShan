import { afterEach, expect, test } from "vitest";
import { z } from "zod";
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
}
function fixture(): { factory: DaemonTransportFactory; attempts: Attempt[] } {
  const attempts: Attempt[] = [];
  const factory: DaemonTransportFactory = () => {
    const sent: Wire[] = [];
    const opens = new Set<() => void>();
    const messages = new Set<(data: unknown, binary: boolean) => void>();
    const transport: DaemonTransport = {
      send: (data) => {
        sent.push(data);
      },
      close: () => {},
      onOpen: (h) => {
        opens.add(h);
        return () => opens.delete(h);
      },
      onClose: () => () => {},
      onError: () => () => {},
      onMessage: (h) => {
        messages.add(h);
        return () => messages.delete(h);
      },
    };
    const attempt: Attempt = {
      sent,
      emitOpen: () => {
        for (const h of opens) h();
      },
      emitMessage: (data) => {
        const binary = typeof data !== "string";
        for (const h of messages) h(data, binary);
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
function last(attempt: Attempt): Record<string, unknown> {
  const raw = attempt.sent.at(-1);
  if (typeof raw !== "string") throw new Error("Expected text");
  const frame = z.record(z.string(), z.unknown()).parse(JSON.parse(raw));
  if (!frame.message || typeof frame.message !== "object") throw new Error("Expected session");
  return z.record(z.string(), z.unknown()).parse(frame.message);
}
function reply(attempt: Attempt, type: string, id: string, payload: Record<string, unknown>): void {
  attempt.emitMessage(session({ type, payload: { ...payload, requestId: id } }));
}
const clients: DaemonClientCore[] = [];
afterEach(async () => {
  for (const c of clients.splice(0).toReversed()) await c.close();
});
async function connected(): Promise<{ client: DaemonClientCore; attempt: Attempt }> {
  const m = fixture();
  const client = new DaemonClientCore({
    url: "ws://wave201.test",
    clientId: "wave201",
    reconnect: { enabled: false },
    transportFactory: m.factory,
    livenessHeartbeat: false,
  });
  clients.push(client);
  const p = client.connect();
  const a = m.attempts[0];
  if (!a) throw new Error("Missing attempt");
  a.emitOpen();
  a.emitMessage(
    session({
      type: "status",
      payload: {
        status: "server_info",
        serverId: "wave201",
        hostname: null,
        version: "0.22.4",
        features: { ownedSubscriptions: true },
      },
    }),
  );
  await p;
  return { client, attempt: a };
}

test("writes a file and preserves the conflict result", async () => {
  const { client, attempt } = await connected();
  const p = client.writeFile({
    cwd: "/repo",
    path: "a.txt",
    content: "new",
    expectedModifiedAt: "old",
  });
  const r = last(attempt);
  expect(r).toMatchObject({ type: "fs.file.write.request", cwd: "/repo", path: "a.txt" });
  reply(attempt, "fs.file.write.response", z.string().parse(r.requestId), {
    result: {
      status: "conflict",
      version: {
        status: "ready",
        cwd: "/repo",
        path: "a.txt",
        size: 3,
        modifiedAt: "new",
        revision: "r2",
      },
    },
  });
  await expect(p).resolves.toMatchObject({ status: "conflict" });
});
test("creates a file entry and returns its path", async () => {
  const { client, attempt } = await connected();
  const p = client.createFileEntry({
    cwd: "/repo",
    parentPath: "src",
    name: "new.ts",
    kind: "file",
  });
  const r = last(attempt);
  reply(attempt, "fs.entry.create.response", z.string().parse(r.requestId), {
    cwd: "/repo",
    parentPath: "src",
    path: "src/new.ts",
    success: true,
    error: null,
  });
  await expect(p).resolves.toMatchObject({ path: "src/new.ts", success: true });
});
test("renames a file entry and preserves server failure", async () => {
  const { client, attempt } = await connected();
  const p = client.renameFileEntry({ cwd: "/repo", path: "a.txt", name: "b.txt" });
  const r = last(attempt);
  reply(attempt, "fs.entry.rename.response", z.string().parse(r.requestId), {
    cwd: "/repo",
    path: "a.txt",
    renamedPath: null,
    success: false,
    error: "exists",
  });
  await expect(p).resolves.toMatchObject({ success: false, error: "exists" });
});
test("duplicates and deletes file entries through namespaced RPCs", async () => {
  const { client, attempt } = await connected();
  const duplicate = client.duplicateFileEntry({ cwd: "/repo", path: "a.txt" });
  let r = last(attempt);
  reply(attempt, "fs.entry.duplicate.response", z.string().parse(r.requestId), {
    cwd: "/repo",
    path: "a.txt",
    duplicatedPath: "a copy.txt",
    success: true,
    error: null,
  });
  await expect(duplicate).resolves.toMatchObject({ duplicatedPath: "a copy.txt" });
  const deleted = client.deleteFileEntry({ cwd: "/repo", path: "a copy.txt" });
  r = last(attempt);
  reply(attempt, "fs.entry.delete.response", z.string().parse(r.requestId), {
    cwd: "/repo",
    path: "a copy.txt",
    success: true,
    error: null,
  });
  await expect(deleted).resolves.toMatchObject({ success: true });
});
test("requests a download token with file metadata", async () => {
  const { client, attempt } = await connected();
  const p = client.requestDownloadToken("/repo", "a.txt", "download-1");
  const r = last(attempt);
  expect(r).toEqual({
    type: "file_download_token_request",
    cwd: "/repo",
    path: "a.txt",
    requestId: "download-1",
  });
  reply(attempt, "file_download_token_response", "download-1", {
    cwd: "/repo",
    path: "a.txt",
    token: "ticket",
    fileName: "a.txt",
    mimeType: "text/plain",
    size: 4,
    error: null,
  });
  await expect(p).resolves.toMatchObject({ token: "ticket", size: 4 });
});
test("lists provider modes with a correlated empty result", async () => {
  const { client, attempt } = await connected();
  const p = client.listProviderModes("codex", { requestId: "modes-1" });
  const r = last(attempt);
  expect(r).toMatchObject({
    type: "list_provider_modes_request",
    provider: "codex",
    requestId: "modes-1",
  });
  reply(attempt, "list_provider_modes_response", "modes-1", {
    provider: "codex",
    modes: [],
    fetchedAt: "2026-12-30T00:00:00.000Z",
  });
  await expect(p).resolves.toMatchObject({ provider: "codex", modes: [] });
});
test("rejects unsupported daemon status capability before making an RPC", async () => {
  const { client, attempt } = await connected();
  await expect(client.getDaemonStatus({ requestId: "status-1" })).rejects.toThrow(
    "Update the host to read daemon status.",
  );
  expect(attempt.sent).toHaveLength(1);
});
test("rejects an in-flight file explorer request after disconnect and ignores its response", async () => {
  const { client, attempt } = await connected();
  const p = client.readFile("/repo", "late.txt", "late-file");
  expect(last(attempt)).toMatchObject({ type: "file_explorer_request", requestId: "late-file" });
  const closing = client.close();
  await expect(p).rejects.toThrow("Daemon client closed");
  await closing;
  attempt.emitMessage(
    session({
      type: "file_explorer_response",
      payload: {
        cwd: "/repo",
        path: "late.txt",
        mode: "file",
        directory: null,
        file: {
          path: "late.txt",
          kind: "text",
          encoding: "utf-8",
          content: "late",
          size: 4,
          modifiedAt: "2026-12-30T00:00:00.000Z",
        },
        error: null,
        requestId: "late-file",
      },
    }),
  );
  expect(client.getConnectionState()).toEqual({ status: "disposed" });
});
