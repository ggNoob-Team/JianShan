import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  decodeFileTransferFrame,
  encodeFileTransferFrame,
  FileTransferOpcode,
  type FileTransferFrame,
} from "@getpaseo/protocol/binary-frames/index";
import pino from "pino";
import { createTempDirSync } from "../../../test-utils/temp-dir.js";
import { expect, onTestFinished, test } from "vitest";
import { SessionDelivery } from "../owned-subscriptions/index.js";
import type {
  FileVersion,
  SessionOutboundMessage,
  FileEntryUploadRequest,
  FileUploadRequest,
  FileExplorerRequest,
} from "../../messages.js";
import {
  WorkspaceFilesSession,
  type WorkspaceFilesSessionHost,
} from "./workspace-files-session.js";
import { createStub } from "../../test-utils/class-mocks.js";
import type { FileObserver } from "../../file-explorer/observer.js";
import type { DownloadTokenStore } from "../../file-download/token-store.js";
import { DaemonStateGuard } from "../../daemon-state-guard.js";

const initial: FileVersion = {
  status: "ready",
  cwd: "/tmp/lane-e-files",
  path: "notes.txt",
  size: 5,
  modifiedAt: "2026-12-28T00:00:00.000Z",
  revision: "rev-1",
  kind: "text",
  mimeType: "text/plain",
};

function createFixture(observer: FileObserver) {
  const emitted: SessionOutboundMessage[] = [];
  const delivered: SessionOutboundMessage[] = [];
  const demandReleases: string[] = [];
  const paseoHome = createTempDirSync("workspace-files-lane-e70h-");
  const host: WorkspaceFilesSessionHost = {
    emit: (message) => emitted.push(message),
    emitBinary: async () => {},
    hasBinaryChannel: () => false,
    retainWorkspaceDemand: (key: string, _cwd: string) => () => demandReleases.push(key),
  };
  const session = new WorkspaceFilesSession({
    host,
    downloadTokenStore: createStub<DownloadTokenStore>({}),
    paseoHome,
    daemonState: new DaemonStateGuard({ paseoHome }),
    logger: pino({ level: "silent" }),
    fileObserver: observer,
  });
  const source = {};
  const delivery = new SessionDelivery((_source, message) => {
    delivered.push(message);
  });
  delivery.attach(source, true);
  return { delivered, delivery, demandReleases, emitted, session, source };
}

test("buffers a file change until bootstrap completes and releases the observer on unsubscribe", async () => {
  let listener: ((version: FileVersion) => void) | undefined;
  let unsubscribeCount = 0;
  const observer = createStub<FileObserver>({
    subscribe: (_input: { cwd: string; path: string }, next: (version: FileVersion) => void) => {
      listener = next;
      next({ ...initial, revision: "rev-before-ready", size: 17 });
      return Promise.resolve({
        initial,
        unsubscribe: () => {
          unsubscribeCount += 1;
        },
      });
    },
  });
  const fixture = createFixture(observer);

  await fixture.delivery.request(
    fixture.source,
    {
      type: "fs.file.subscribe.request",
      cwd: initial.cwd,
      path: initial.path,
      requestId: "file-subscribe",
    },
    () =>
      fixture.session.handleFileSubscribeRequest(
        {
          type: "fs.file.subscribe.request",
          cwd: initial.cwd,
          path: initial.path,
          requestId: "file-subscribe",
        },
        fixture.delivery,
      ),
  );

  expect(fixture.emitted).toEqual([
    {
      type: "fs.file.subscribe.response",
      payload: {
        requestId: "file-subscribe",
        subscriptionId: expect.any(String),
        initial,
      },
    },
  ]);
  expect(fixture.delivered).toEqual([
    {
      type: "fs.file.update",
      payload: {
        subscriptionId: expect.any(String),
        version: { ...initial, revision: "rev-before-ready", size: 17 },
      },
    },
  ]);
  const response = fixture.emitted[0];
  if (!response || response.type !== "fs.file.subscribe.response")
    throw new Error("Missing file subscription response");
  const subscriptionId = response.payload.subscriptionId;

  if (!listener) throw new Error("File observer did not retain its listener");
  listener({ ...initial, revision: "rev-after-ready", size: 19 });
  expect(fixture.delivered).toHaveLength(2);
  expect(fixture.delivered[1]).toEqual({
    type: "fs.file.update",
    payload: {
      subscriptionId,
      version: { ...initial, revision: "rev-after-ready", size: 19 },
    },
  });

  await fixture.delivery.request(
    fixture.source,
    {
      type: "fs.file.unsubscribe.request",
      subscriptionId,
      requestId: "file-unsubscribe",
    },
    () =>
      fixture.session.handleFileUnsubscribeRequest(
        { type: "fs.file.unsubscribe.request", subscriptionId, requestId: "file-unsubscribe" },
        fixture.delivery,
      ),
  );
  expect(unsubscribeCount).toBe(1);
  expect(fixture.demandReleases).toHaveLength(1);
  expect(fixture.emitted.at(-1)).toEqual({
    type: "fs.file.unsubscribe.response",
    payload: { subscriptionId, requestId: "file-unsubscribe" },
  });

  listener({ ...initial, revision: "rev-late", size: 21 });
  expect(fixture.delivered).toHaveLength(2);
  await fixture.delivery.close();
});

test("turns a file observer rejection into an error initial snapshot and releases ownership", async () => {
  const observer = createStub<FileObserver>({
    subscribe: async () => {
      throw new Error("watcher unavailable");
    },
  });
  const fixture = createFixture(observer);

  await fixture.delivery.request(
    fixture.source,
    {
      type: "fs.file.subscribe.request",
      cwd: initial.cwd,
      path: initial.path,
      requestId: "file-failure",
    },
    () =>
      fixture.session.handleFileSubscribeRequest(
        {
          type: "fs.file.subscribe.request",
          cwd: initial.cwd,
          path: initial.path,
          requestId: "file-failure",
        },
        fixture.delivery,
      ),
  );

  expect(fixture.emitted).toEqual([
    {
      type: "fs.file.subscribe.response",
      payload: {
        requestId: "file-failure",
        subscriptionId: expect.any(String),
        initial: {
          status: "error",
          cwd: initial.cwd,
          path: initial.path,
          error: "watcher unavailable",
        },
      },
    },
  ]);
  expect(fixture.delivered).toEqual([]);
  expect(fixture.delivery.registrationCount).toBe(0);
  expect(fixture.demandReleases).toHaveLength(1);
  await fixture.delivery.close();
});

function workspaceChannel(sendBinary?: WorkspaceFilesSessionHost["emitBinary"]) {
  const cwd = createTempDirSync("files-channel-");
  const paseoHome = createTempDirSync("files-state-");
  const frames: Array<{ source: object | null; message: SessionOutboundMessage }> = [];
  const delivery = new SessionDelivery((source, message) => {
    frames.push({ source, message });
  });
  const session = new WorkspaceFilesSession({
    host: {
      emit(message, source) {
        frames.push({ source: source ?? null, message });
      },
      emitBinary:
        sendBinary ??
        (async () => {
          throw new Error("No binary transport");
        }),
      hasBinaryChannel: () => Boolean(sendBinary),
      retainWorkspaceDemand() {
        throw new Error("Unexpected subscription");
      },
    },
    downloadTokenStore: createStub<DownloadTokenStore>({}),
    paseoHome,
    daemonState: new DaemonStateGuard({ paseoHome }),
    logger: pino({ level: "silent" }),
    fileObserver: createStub<FileObserver>({}),
  });
  onTestFinished(() => delivery.close());
  function reader(name: string) {
    const source = { name };
    delivery.attach(source, true);
    return source;
  }
  function take(source: object | null = null) {
    const messages = frames.splice(0);
    expect(messages.map((entry) => entry.source)).toEqual([source]);
    const entry = messages[0];
    if (!entry) throw new Error("Missing response");
    return entry.message;
  }
  async function upload(source: object, request: FileEntryUploadRequest | FileUploadRequest) {
    await delivery.request(source, request, async () => {
      if (request.type === "fs.entry.upload.request")
        session.handleFileEntryUploadRequest(request, delivery);
      else session.handleFileUploadRequest(request, delivery);
    });
    const { requestId } = request;
    function transfer(input: Parameters<typeof encodeFileTransferFrame>[0]) {
      const decoded = decodeFileTransferFrame(encodeFileTransferFrame(input));
      if (!decoded) throw new Error("Invalid test transfer");
      return session.handleFileTransferFrame(decoded, source);
    }
    return {
      begin: () =>
        transfer({
          opcode: FileTransferOpcode.FileBegin,
          requestId,
          metadata: {
            mime: "text/plain",
            size: request.size,
            encoding: "binary",
            modifiedAt: "2026-12-01T00:00:00.000Z",
            fileName: request.fileName,
          },
        }),
      chunk: (text: string) =>
        transfer({
          opcode: FileTransferOpcode.FileChunk,
          requestId,
          payload: new TextEncoder().encode(text),
        }),
      end: () => transfer({ opcode: FileTransferOpcode.FileEnd, requestId }),
    };
  }
  return { cwd, paseoHome, session, frames, reader, take, delivery, upload };
}

test("a stale edit reports the winning version; retry, duplicate and rename keep the original and copies independent", async () => {
  const { cwd, session, reader, take } = workspaceChannel();
  const author = reader("author"),
    peer = reader("peer");
  const path = "notes.txt";
  const create = {
    cwd,
    parentPath: ".",
    name: path,
    kind: "file",
    type: "fs.entry.create.request",
    requestId: "new",
  } as const;
  await session.handleFileEntryCreateRequest(create);
  expect(take()).toEqual({
    type: "fs.entry.create.response",
    payload: { cwd, parentPath: ".", path, success: true, error: null, requestId: "new" },
  });
  const read = {
    type: "file_explorer_request",
    cwd,
    path,
    mode: "file",
    requestId: "read",
    acceptBinary: true,
  } satisfies FileExplorerRequest;
  await session.handleFileExplorerRequest(read, author);
  const baseline = take(author);
  if (baseline.type !== "file_explorer_response" || !baseline.payload.file?.revision)
    throw new Error("Expected readable file with a revision");
  const { modifiedAt, revision } = baseline.payload.file;
  const write = {
    type: "fs.file.write.request",
    cwd,
    path,
    content: "first",
    expectedModifiedAt: modifiedAt,
    expectedRevision: revision,
    requestId: "save",
  } as const;
  await session.handleFileWriteRequest(write);
  const saved = take();
  if (
    saved.type !== "fs.file.write.response" ||
    saved.payload.result.status !== "written" ||
    !saved.payload.result.revision
  )
    throw new Error("Save did not return a new revision");
  const winner = saved.payload.result;
  expect(winner.size).toBe(5);
  expect(winner.revision).not.toBe(revision);
  await session.handleFileWriteRequest({ ...write, requestId: "stale", content: "second" });
  expect(take()).toEqual({
    type: "fs.file.write.response",
    payload: {
      requestId: "stale",
      result: {
        status: "conflict",
        version: {
          status: "ready",
          cwd,
          path,
          size: 5,
          modifiedAt: winner.modifiedAt,
          revision: winner.revision,
        },
      },
    },
  });
  expect(await readFile(join(cwd, path), "utf8")).toBe("first");
  await session.handleFileExplorerRequest({ ...read, ifRevision: winner.revision }, peer);
  expect(take(peer)).toMatchObject({
    type: "file_explorer_response",
    payload: {
      requestId: "read",
      cwd,
      path,
      mode: "file",
      notModified: true,
      revision: winner.revision,
      modifiedAt: winner.modifiedAt,
      size: 5,
      file: null,
      error: null,
    },
  });
  await session.handleFileWriteRequest({
    ...write,
    requestId: "retry",
    content: "second",
    expectedRevision: winner.revision,
    expectedModifiedAt: winner.modifiedAt,
  });
  expect(take()).toMatchObject({
    type: "fs.file.write.response",
    payload: { requestId: "retry", result: { status: "written", size: 6 } },
  });
  await session.handleFileExplorerRequest({ ...read, ifRevision: winner.revision }, peer);
  expect(take(peer)).toMatchObject({
    type: "file_explorer_response",
    payload: {
      requestId: "read",
      cwd,
      path,
      file: { path, content: "second", size: 6, encoding: "utf-8" },
      error: null,
    },
  });
  for (const copy of ["notes copy.txt", "notes copy 2.txt"]) {
    await session.handleFileEntryDuplicateRequest({
      type: "fs.entry.duplicate.request",
      requestId: copy,
      cwd,
      path,
    });
    expect(take()).toEqual({
      type: "fs.entry.duplicate.response",
      payload: { requestId: copy, cwd, path, duplicatedPath: copy, success: true, error: null },
    });
  }
  const rename = {
    type: "fs.entry.rename.request",
    cwd,
    path: "notes copy.txt",
    name: path,
    requestId: "rename",
  } as const;
  await session.handleFileEntryRenameRequest(rename);
  expect(take()).toEqual({
    type: "fs.entry.rename.response",
    payload: {
      requestId: "rename",
      cwd,
      path: rename.path,
      renamedPath: null,
      success: false,
      error: '"notes.txt" already exists',
    },
  });
  await session.handleFileEntryRenameRequest({ ...rename, name: "final.txt", requestId: "retry" });
  expect(take()).toEqual({
    type: "fs.entry.rename.response",
    payload: {
      requestId: "retry",
      cwd,
      path: rename.path,
      renamedPath: "final.txt",
      success: true,
      error: null,
    },
  });
  await session.handleFileEntryDeleteRequest({
    type: "fs.entry.delete.request",
    cwd,
    path,
    requestId: "remove",
  });
  expect(take()).toEqual({
    type: "fs.entry.delete.response",
    payload: { requestId: "remove", cwd, path, success: true, error: null },
  });
  await session.handleFileExplorerRequest(
    { type: "file_explorer_request", cwd, mode: "list", requestId: "list" },
    author,
  );
  expect(take(author)).toMatchObject({
    type: "file_explorer_response",
    payload: {
      requestId: "list",
      cwd,
      mode: "list",
      file: null,
      error: null,
      directory: {
        entries: [
          { path: "final.txt", size: 6 },
          { path: "notes copy 2.txt", size: 6 },
        ],
      },
    },
  });
  expect(await readFile(join(cwd, "final.txt"), "utf8")).toBe("second");
});

test("binary reads stop at a failed send, respect the byte limit even for a matching revision, and restart with a complete frame sequence", async () => {
  const sent: Array<{ source: object | undefined; frame: FileTransferFrame }> = [];
  let connected = false;
  const { cwd, reader, take, session, frames } = workspaceChannel(async (bytes, source) => {
    const frame = decodeFileTransferFrame(bytes);
    if (!frame) throw new Error("Unrecognized transfer");
    sent.push({ source, frame });
    if (!connected && frame.opcode === FileTransferOpcode.FileChunk)
      throw new Error("Transport interrupted");
  });
  const path = "copy.txt";
  await writeFile(join(cwd, path), "editor");
  const one = reader("one"),
    two = reader("two");
  const request = {
    type: "file_explorer_request",
    cwd,
    path,
    mode: "file",
    requestId: "fetch",
    acceptBinary: true,
  } satisfies FileExplorerRequest;
  await session.handleFileExplorerRequest(request, one);
  expect(take(one)).toEqual({
    type: "file_explorer_response",
    payload: {
      cwd,
      path,
      mode: "file",
      requestId: "fetch",
      file: null,
      directory: null,
      error: "Transport interrupted",
    },
  });
  expect(sent.map(({ source, frame }) => [source, frame.opcode, frame.requestId])).toEqual([
    [one, FileTransferOpcode.FileBegin, "fetch"],
    [one, FileTransferOpcode.FileChunk, "fetch"],
  ]);
  const begin = sent[0]?.frame;
  if (begin?.opcode !== FileTransferOpcode.FileBegin || !begin.metadata.revision)
    throw new Error("Missing binary header");
  const { revision } = begin.metadata;
  sent.length = 0;
  connected = true;
  for (const ifRevision of [undefined, revision]) {
    await session.handleFileExplorerRequest({ ...request, maxBytes: 5, ifRevision }, two);
    expect(take(two)).toEqual({
      type: "file_explorer_response",
      payload: {
        cwd,
        path,
        mode: "file",
        requestId: "fetch",
        file: null,
        directory: null,
        error: "File is too large to display",
      },
    });
  }
  expect(sent).toEqual([]);
  await session.handleFileExplorerRequest({ ...request, maxBytes: 6 }, two);
  expect(sent).toEqual([
    { source: two, frame: begin },
    {
      source: two,
      frame: {
        opcode: FileTransferOpcode.FileChunk,
        requestId: "fetch",
        payload: new TextEncoder().encode("editor"),
      },
    },
    {
      source: two,
      frame: { opcode: FileTransferOpcode.FileEnd, requestId: "fetch", payload: new Uint8Array() },
    },
  ]);
  expect(frames).toEqual([]);
});

test("same-ID uploads are source-owned: reconnect resumes only its partial file, while a concurrent attachment finishes separately", async () => {
  const { cwd, reader, upload, take, session, delivery, frames, paseoHome } = workspaceChannel();
  const left = reader("left"),
    right = reader("right");
  const requestId = "transfer";
  const target = { cwd, parentPath: ".", fileName: "report.txt", uploadId: "editor-upload" };
  const request = {
    ...target,
    type: "fs.entry.upload.request",
    size: 6,
    requestId,
  } satisfies FileEntryUploadRequest;
  const attachment = {
    type: "file.upload.request",
    fileName: "note.txt",
    mimeType: "text/plain",
    modifiedAt: "2026-12-01T00:00:00.000Z",
    size: 3,
    requestId,
  } satisfies FileUploadRequest;
  const a = await upload(left, request),
    b = await upload(right, attachment);
  await Promise.all([a.begin(), b.begin()]);
  await Promise.all([a.chunk("one"), b.chunk("two")]);
  expect(delivery.registrationCount).toBe(2);
  await delivery.detach(left);
  await a.end();
  expect(frames).toEqual([]);
  expect(delivery.sourceRegistrationCount(right)).toBe(1);
  await b.end();
  const response = take(right);
  if (response.type !== "file.upload.response" || !response.payload.file)
    throw new Error("Missing attachment result");
  const uploaded = response.payload.file;
  expect(response.payload).toEqual({
    requestId,
    error: null,
    file: {
      type: "uploaded_file",
      id: uploaded.id,
      fileName: "note.txt",
      mimeType: "text/plain",
      size: 3,
      path: join(paseoHome, "uploads", uploaded.id, "note.txt"),
    },
  });
  expect(await readFile(uploaded.path, "utf8")).toBe("two");
  const resume = reader("resume");
  async function status() {
    await session.handleFileEntryUploadStatusRequest({
      ...target,
      type: "fs.entry.upload.status.request",
      requestId: "status",
    });
    return take();
  }
  const partial = {
    type: "fs.entry.upload.status.response",
    payload: {
      cwd,
      parentPath: ".",
      uploadId: target.uploadId,
      receivedBytes: 3,
      exists: true,
      error: null,
      requestId: "status",
    },
  };
  expect(await status()).toEqual(partial);
  const stale = await upload(resume, { ...request, offset: 2 });
  await stale.begin();
  expect(take(resume)).toEqual({
    type: "fs.entry.upload.response",
    payload: {
      cwd,
      parentPath: ".",
      path: null,
      success: false,
      alreadyExists: false,
      error: "Upload session is out of date. Refresh the upload status and try again.",
      requestId,
    },
  });
  expect(await status()).toEqual(partial);
  const continuation = await upload(resume, { ...request, offset: 3 });
  await continuation.begin();
  await continuation.chunk("two");
  await continuation.end();
  expect(take(resume)).toEqual({
    type: "fs.entry.upload.response",
    payload: {
      cwd,
      parentPath: ".",
      path: target.fileName,
      success: true,
      alreadyExists: false,
      error: null,
      requestId,
    },
  });
  expect(await readFile(join(cwd, target.fileName), "utf8")).toBe("onetwo");
  expect(await status()).toEqual({
    ...partial,
    payload: { ...partial.payload, exists: false, receivedBytes: 0 },
  });
  await delivery.close();
  expect(delivery.registrationCount).toBe(0);
});

test("entry upload rejects invalid resume state and a short replacement without damaging the original file", async () => {
  const { cwd, reader, upload, take, delivery } = workspaceChannel();
  const source = reader("replacement");
  const name = "changes.txt";
  await writeFile(join(cwd, name), "saved");
  const request = {
    type: "fs.entry.upload.request",
    cwd,
    parentPath: ".",
    fileName: name,
    requestId: "replace",
    size: 4,
  } satisfies FileEntryUploadRequest;
  const failure = (error: string, alreadyExists = false) => ({
    type: "fs.entry.upload.response",
    payload: {
      cwd,
      parentPath: ".",
      path: null,
      success: false,
      alreadyExists,
      error,
      requestId: "replace",
    },
  });
  await upload(source, { ...request, offset: 5 });
  expect(take(source)).toEqual(failure("Upload offset exceeds the declared size."));
  await upload(source, { ...request, offset: 1 });
  expect(take(source)).toEqual(failure("Upload session id is required to resume."));
  const conflict = await upload(source, request);
  await conflict.begin();
  expect(take(source)).toEqual(failure('"changes.txt" already exists', true));
  const incomplete = await upload(source, { ...request, overwrite: true });
  await incomplete.begin();
  await incomplete.chunk("two");
  await incomplete.end();
  expect(take(source)).toEqual(failure("Upload size mismatch: expected 4, received 3."));
  expect(await readdir(cwd)).toEqual([name]);
  expect(await readFile(join(cwd, name), "utf8")).toBe("saved");
  const retry = await upload(source, { ...request, overwrite: true });
  await Promise.all([retry.begin(), retry.chunk("ne"), retry.chunk("xt"), retry.end()]);
  expect(take(source)).toEqual({
    type: "fs.entry.upload.response",
    payload: {
      cwd,
      parentPath: ".",
      path: name,
      success: true,
      alreadyExists: false,
      error: null,
      requestId: "replace",
    },
  });
  await delivery.close();
  expect(await readFile(join(cwd, name), "utf8")).toBe("next");
  expect(delivery.registrationCount).toBe(0);
});
