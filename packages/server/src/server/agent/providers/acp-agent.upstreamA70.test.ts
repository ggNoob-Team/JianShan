import { ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";
import {
  AgentSideConnection,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type Agent,
  type AgentCapabilities,
  type InitializeRequest,
  type LoadSessionRequest,
  type PromptRequest,
  type PromptResponse,
  type SessionUpdate,
  type RequestPermissionResponse,
} from "@agentclientprotocol/sdk";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { spawnProcess } from "../../../utils/spawn.js";
import type { ProcessTerminator, TerminateWithTreeKillOptions } from "../../../utils/tree-kill.js";
import type { AgentSession, AgentStreamEvent } from "../agent-sdk-types.js";
import { ACPAgentClient, ACPAgentSession } from "./acp-agent.js";

vi.mock(import("../../../utils/spawn.js"), async (original) => ({
  ...(await original()),
  spawnProcess: vi.fn<typeof spawnProcess>(),
}));
vi.mock(import("../provider-launch-config.js"), async (original) => ({
  ...(await original()),
  async checkProviderLaunchAvailable() {
    return { available: true, resolvedPath: "/offline/acp" };
  },
}));

const provider = "offline-acp";
const sessionId = "native-42";
const cwd = process.cwd();
const config = { provider, cwd };
const timestamp = "2026-12-28T12:00:00.000Z";
const clientMessageId = "271ac842-1d86-40a2-b6f4-84738539a10f";
const assistantId = "af94b7d7-76b2-40e2-bfb5-04151f576ecc";
const handle = { provider, sessionId, metadata: { cwd } };

afterEach(() => {
  vi.mocked(spawnProcess).mockReset();
  vi.useRealTimers();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// Only the child boundary is synthetic. Both SDK peers encode and parse NDJSON.
class MemoryChild extends ChildProcess {
  override stdin = new PassThrough();
  override stdout = new PassThrough();
  override stderr = new PassThrough();
  readonly terminations: TerminateWithTreeKillOptions[] = [];
  readonly closedSessions: string[] = [];
  readonly cancellations: string[] = [];
  readonly handshakes: InitializeRequest[] = [];
  readonly peer: AgentSideConnection;
  timeOutOnce = false;

  constructor(
    capabilities: AgentCapabilities,
    handlers: (peer: AgentSideConnection) => Partial<Agent>,
  ) {
    super();
    const incoming = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.stdin.on("data", (bytes: Buffer) => controller.enqueue(bytes));
        this.stdin.once("close", () => controller.close());
      },
    });
    const outgoing = new WritableStream<Uint8Array>({
      write: (bytes) => {
        this.stdout.write(bytes);
      },
    });
    this.peer = new AgentSideConnection(
      (peer) => ({
        initialize: async (request) => {
          this.handshakes.push(request);
          return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: capabilities };
        },
        async authenticate() {
          throw new Error("Authentication is not part of the offline protocol");
        },
        async newSession() {
          return { sessionId };
        },
        async prompt() {
          throw new Error("unexpected prompt");
        },
        cancel: async (request) => {
          this.cancellations.push(request.sessionId);
        },
        unstable_closeSession: async (request) => {
          this.closedSessions.push(request.sessionId);
          return {};
        },
        ...handlers(peer),
      }),
      ndJsonStream(outgoing, incoming),
    );
    vi.mocked(spawnProcess).mockImplementationOnce(() => {
      queueMicrotask(() => this.emit("spawn"));
      return this;
    });
    onTestFinished(() => this.disposePipes());
  }

  disposePipes() {
    this.stdin.destroy();
    this.stdout.end();
    this.stderr.end();
  }
}

const terminate: ProcessTerminator = async (child, options) => {
  if (!(child instanceof MemoryChild)) throw new Error("unexpected child");
  child.terminations.push(options);
  if (child.timeOutOnce) {
    child.timeOutOnce = false;
    return "kill-timeout";
  }
  child.disposePipes();
  await child.peer.closed;
  return "terminated";
};

function client() {
  return new ACPAgentClient({
    provider,
    logger: createTestLogger(),
    defaultCommand: ["offline-acp", "--stdio"],
    terminateProcess: terminate,
    interruptGraceMs: 50,
    interruptKillGraceMs: 25,
    now: () => 1000,
  });
}
function record(session: AgentSession) {
  const events: AgentStreamEvent[] = [];
  const stop = session.subscribe((event) => {
    events.push(event);
  });
  onTestFinished(stop);
  return events;
}
function notify(peer: AgentSideConnection, update: SessionUpdate, id = sessionId) {
  return peer.sessionUpdate({ sessionId: id, update });
}
function user(text: string, messageId = clientMessageId): SessionUpdate {
  return { sessionUpdate: "user_message_chunk", messageId, content: { type: "text", text } };
}
function answer(text: string): SessionUpdate {
  return {
    sessionUpdate: "agent_message_chunk",
    messageId: assistantId,
    content: { type: "text", text },
  };
}
async function history(session: AgentSession) {
  const events: AgentStreamEvent[] = [];
  for await (const event of session.streamHistory()) events.push(event);
  return events;
}
const closable = { sessionCapabilities: { close: {} } };
const normalStop = { gracefulTimeoutMs: 2000, forceTimeoutMs: 2000 };

test("early ACP metadata belongs to its native session and streamed results stay correlated with one submitted turn", async () => {
  const prompts: PromptRequest[] = [];
  const child = new MemoryChild(closable, (peer) => ({
    async newSession() {
      await notify(peer, {
        sessionUpdate: "session_info_update",
        title: "  Reports  ",
        updatedAt: timestamp,
      });
      await notify(peer, {
        sessionUpdate: "available_commands_update",
        availableCommands: [
          { name: "audit", description: "Review results", input: { hint: "path" } },
        ],
      });
      await notify(
        peer,
        { sessionUpdate: "session_info_update", title: "Different session" },
        "elsewhere",
      );
      return { sessionId };
    },
    async prompt(request) {
      prompts.push(request);
      await notify(peer, user("provider echo"));
      await notify(peer, answer("wrong session"), "elsewhere");
      await notify(peer, {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "Reading" },
      });
      await notify(peer, {
        sessionUpdate: "tool_call",
        toolCallId: "lookup",
        kind: "search",
        title: "Docs",
        status: "in_progress",
        rawInput: { query: "reference" },
      });
      await notify(peer, {
        sessionUpdate: "tool_call_update",
        toolCallId: "lookup",
        status: "completed",
        rawOutput: {
          action: {
            type: "open_page",
            url: "https://docs.invalid/b",
            sources: [{ url: "https://docs.invalid/a", title: "A" }],
          },
          results: [
            { url: "https://docs.invalid/a", title: "duplicate" },
            { url: "file:///local" },
          ],
        },
      });
      await notify(peer, answer("Ready"));
      await notify(peer, answer("Ready now"));
      return {
        stopReason: "end_turn",
        usage: { inputTokens: 12, outputTokens: 4, cachedReadTokens: 3, totalTokens: 16 },
      };
    },
  }));
  const session = await client().createSession({
    ...config,
    providerOptions: { clientCapabilities: { terminal: false, fs: { readTextFile: true } } },
  });
  onTestFinished(() => session.close());
  if (!(session instanceof ACPAgentSession)) throw new Error("Expected native ACP session");
  expect(child.handshakes).toMatchObject([
    {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { terminal: false, fs: { readTextFile: true, writeTextFile: false } },
    },
  ]);
  expect(session.describePersistence()).toEqual({
    provider,
    sessionId,
    nativeHandle: sessionId,
    metadata: { ...config, title: "Reports" },
  });
  await expect(session.getRuntimeInfo()).resolves.toMatchObject({
    provider,
    sessionId,
    extra: { title: "Reports", updatedAt: timestamp },
  });
  await expect(session.listCommands()).resolves.toEqual([
    { name: "audit", description: "Review results", argumentHint: "path", kind: "command" },
  ]);
  const events = record(session);
  const result = await session.run(
    [
      { type: "text", text: "Read " },
      { type: "image", data: "YQ==", mimeType: "image/png" },
      { type: "text", text: "this" },
    ],
    { clientMessageId },
  );
  expect(prompts).toEqual([
    {
      sessionId,
      messageId: clientMessageId,
      prompt: [
        { type: "text", text: "Read " },
        { type: "image", data: "YQ==", mimeType: "image/png" },
        { type: "text", text: "this" },
      ],
    },
  ]);
  const tool = {
    type: "tool_call",
    callId: "lookup",
    name: "search",
    metadata: { kind: "search", title: "Docs" },
    error: null,
  };
  const timeline = [
    { type: "user_message", messageId: clientMessageId, clientMessageId, text: "Read this" },
    { type: "reasoning", text: "Reading" },
    {
      ...tool,
      status: "running",
      detail: { type: "search", query: "reference", toolName: "search" },
    },
    {
      ...tool,
      status: "completed",
      detail: {
        type: "search",
        query: "reference",
        toolName: "web_search",
        webResults: [
          { url: "https://docs.invalid/a", title: "A" },
          { url: "https://docs.invalid/b", title: "https://docs.invalid/b" },
        ],
      },
    },
    { type: "assistant_message", text: "Ready", messageId: assistantId },
    { type: "assistant_message", text: "Ready now", messageId: assistantId },
  ];
  const usage = { inputTokens: 12, outputTokens: 4, cachedInputTokens: 3 };
  expect(result).toEqual({ sessionId, timeline, finalText: "Ready now", usage });
  const started = events.find((event) => event.type === "turn_started");
  if (!started?.turnId) throw new Error("missing turn id");
  const turnId = started.turnId;
  const thread = { type: "thread_started", provider, sessionId };
  expect(events).toEqual([
    thread,
    thread,
    { type: "turn_started", provider, turnId },
    ...timeline.map((item) => ({ type: "timeline", turnId, provider, item })),
    { type: "turn_completed", provider, turnId, usage },
  ]);
  await expect(session.canStopRuntime()).resolves.toBe(true);
  await session.close();
  await session.close();
  expect(child.closedSessions).toEqual([sessionId]);
  expect(child.terminations).toEqual([normalStop]);
  expect(child.peer.signal.aborted).toBe(true);
  await expect(session.startTurn("late")).rejects.toThrow("offline-acp session is closed");
});

test("import uses the loaded title and cwd, drains replay exactly once, then accepts live traffic without leaking history", async () => {
  const loaded: LoadSessionRequest[] = [];
  const child = new MemoryChild({ ...closable, loadSession: true }, (peer) => ({
    async loadSession(request) {
      loaded.push(request);
      await notify(peer, { sessionUpdate: "session_info_update", title: "  Recovered work  " });
      await notify(peer, user("old "));
      await notify(peer, user("question"));
      await notify(peer, answer("not mine"), "other");
      await notify(peer, answer("old reply"));
      await notify(peer, user("unsent follow-up", assistantId));
      return {};
    },
    async prompt() {
      await notify(peer, answer("live reply"));
      return { stopReason: "end_turn" };
    },
  }));
  const imported = await client().importSession(
    { providerHandleId: sessionId, cwd },
    { config: { provider, cwd: "/old" }, storedConfig: { provider, cwd: "/old" } },
  );
  const { session } = imported;
  onTestFinished(() => session.close());
  expect(loaded).toEqual([{ sessionId, cwd, mcpServers: [] }]);
  expect(imported.config).toEqual({ ...config, title: "Recovered work" });
  expect(imported.persistence).toEqual({
    provider,
    sessionId,
    nativeHandle: sessionId,
    metadata: { ...config, title: "Recovered work" },
  });
  expect(imported.timeline).toEqual([
    { item: { type: "user_message", messageId: clientMessageId, text: "old question" } },
    { item: { type: "assistant_message", messageId: assistantId, text: "old reply" } },
    { item: { type: "user_message", messageId: assistantId, text: "unsent follow-up" } },
  ]);
  await expect(history(session)).resolves.toEqual([]);
  await expect(session.run("continue", { clientMessageId })).resolves.toEqual({
    sessionId,
    finalText: "live reply",
    timeline: [
      { type: "user_message", text: "continue", messageId: clientMessageId, clientMessageId },
      { type: "assistant_message", messageId: assistantId, text: "live reply" },
    ],
  });
  await session.close();
  expect(child.closedSessions).toEqual([sessionId]);
  expect(child.terminations).toEqual([normalStop]);
});

test("a terminal tool update cancels only its own permission; a failed prompt clears the remainder before retry", async () => {
  const fail = deferred<void>();
  const requests: Promise<RequestPermissionResponse>[] = [];
  const child = new MemoryChild(closable, (peer) => ({
    async prompt() {
      if (requests.length) {
        await notify(peer, answer("recovered"));
        return { stopReason: "end_turn" };
      }
      for (const toolCallId of ["first", "second"]) {
        requests.push(
          peer.requestPermission({
            sessionId,
            toolCall: {
              toolCallId,
              title: toolCallId,
              kind: "read",
              rawInput: { path: `/${toolCallId}` },
            },
            options: [
              { optionId: "yes", name: "Allow", kind: "allow_once" },
              { optionId: "no", name: "Deny", kind: "reject_once" },
            ],
          }),
        );
      }
      await fail.promise;
      throw new RequestError(-32009, "Cannot finish", { error: { message: "session busy" } });
    },
  }));
  const session = await client().createSession(config);
  onTestFinished(() => session.close());
  if (!(session instanceof ACPAgentSession)) throw new Error("Expected ACP permission support");
  const events = record(session);
  const ready = deferred<void>();
  const failed = deferred<void>();
  session.subscribe((event) => {
    if (event.type === "permission_requested" && session.getPendingPermissions().length === 2)
      ready.resolve();
    if (event.type === "turn_failed") failed.resolve();
  });
  const { turnId } = await session.startTurn("check both");
  await ready.promise;
  await expect(session.canStopRuntime()).resolves.toBe(false);
  await expect(session.startTurn("overlap")).rejects.toThrow("A foreground turn is already active");
  const [first, second] = session.getPendingPermissions();
  if (!first || !second) throw new Error("missing requests");
  expect(first.id).not.toBe(second.id);
  expect(events.filter((event) => event.type === "permission_requested")).toMatchObject([
    {
      turnId,
      request: {
        id: first.id,
        metadata: { toolCallId: "first" },
        detail: { type: "read", filePath: "/first" },
      },
    },
    {
      turnId,
      request: {
        id: second.id,
        metadata: { toolCallId: "second" },
        detail: { type: "read", filePath: "/second" },
      },
    },
  ]);
  await expect(
    session.respondToPermission(second.id, { behavior: "deny", selectedActionId: "yes" }),
  ).rejects.toThrow("ACP permission action 'yes' does not exist or does not match 'deny' behavior");
  expect(session.getPendingPermissions()).toEqual([first, second]);
  await notify(child.peer, {
    sessionUpdate: "tool_call_update",
    toolCallId: "first",
    status: "failed",
    rawOutput: { message: "removed" },
  });
  const cancelled = { outcome: { outcome: "cancelled" } };
  await expect(requests[0]).resolves.toEqual(cancelled);
  expect(session.getPendingPermissions()).toEqual([second]);
  fail.resolve();
  await failed.promise;
  await expect(Promise.all(requests)).resolves.toEqual([cancelled, cancelled]);
  const resolved = {
    type: "permission_resolved",
    provider,
    turnId,
    resolution: { behavior: "deny", message: "Permission request canceled" },
  };
  expect(events.slice(-4)).toMatchObject([
    { ...resolved, requestId: first.id },
    {
      type: "timeline",
      provider,
      turnId,
      item: { type: "tool_call", callId: "first", status: "failed", error: { message: "removed" } },
    },
    { ...resolved, requestId: second.id },
    {
      type: "turn_failed",
      provider,
      turnId,
      error: "Cannot finish: session busy",
      code: "-32009",
      diagnostic:
        'Cannot finish: session busy | code=-32009 | data={"error":{"message":"session busy"}}',
    },
  ]);
  expect(session.getPendingPermissions()).toEqual([]);
  await expect(session.canStopRuntime()).resolves.toBe(true);
  await expect(session.respondToPermission(second.id, { behavior: "allow" })).rejects.toThrow(
    `No pending permission request with id '${second.id}'`,
  );
  const retry = await session.run("retry", { clientMessageId });
  expect(retry).toEqual({
    sessionId,
    finalText: "recovered",
    timeline: [
      { type: "user_message", text: "retry", messageId: clientMessageId, clientMessageId },
      { type: "assistant_message", text: "recovered", messageId: assistantId },
    ],
  });
  const ending = events.at(-1);
  if (ending?.type !== "turn_completed" || !ending.turnId)
    throw new Error("retry did not complete");
  expect(ending.turnId).not.toBe(turnId);
  expect(events.slice(-4)).toEqual([
    { type: "turn_started", provider, turnId: ending.turnId },
    ...retry.timeline.map((item) => ({ type: "timeline", provider, turnId: ending.turnId, item })),
    { type: "turn_completed", provider, turnId: ending.turnId },
  ]);
  await session.close();
  expect(child.cancellations).toEqual([]);
  expect(child.closedSessions).toEqual([sessionId]);
  expect(child.terminations).toEqual([normalStop]);
});

test("concurrent interrupts retire one unresponsive runtime, cancel its running tool and reopen on the resume-only transport", async () => {
  const capabilities = { sessionCapabilities: { resume: {}, close: {} } };
  const cancelReceived = deferred<void>();
  const cancellations: string[] = [];
  const stalled = deferred<PromptResponse>();
  const child = new MemoryChild(capabilities, (peer) => ({
    async prompt() {
      await notify(peer, {
        sessionUpdate: "tool_call",
        toolCallId: "read",
        kind: "read",
        title: "Read",
        status: "in_progress",
        rawInput: { file: "/file", line: 5, limit: 9 },
      });
      return stalled.promise;
    },
    async cancel(request) {
      cancellations.push(request.sessionId);
      cancelReceived.resolve();
    },
  }));
  const acp = client();
  const session = await acp.createSession(config);
  onTestFinished(() => session.close());
  const persistence = session.describePersistence();
  if (!persistence) throw new Error("missing recovery handle");
  const events = record(session);
  const toolStarted = deferred<void>();
  session.subscribe((event) => {
    if (event.type === "timeline" && event.item.type === "tool_call") toolStarted.resolve();
  });
  const { turnId } = await session.startTurn("read");
  await toolStarted.promise;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const interrupts = Promise.all([session.interrupt(), session.interrupt()]);
  await cancelReceived.promise;
  await vi.advanceTimersByTimeAsync(49);
  expect(child.terminations).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  await interrupts;
  vi.useRealTimers();
  expect(cancellations).toEqual([sessionId]);
  expect(child.terminations).toEqual([{ gracefulTimeoutMs: 25, forceTimeoutMs: 25 }]);
  expect([child.stdin.destroyed, child.stdout.destroyed, child.stderr.destroyed]).toEqual([
    true,
    true,
    true,
  ]);
  const tool = {
    type: "tool_call",
    callId: "read",
    name: "read",
    metadata: { kind: "read", title: "Read" },
    detail: { type: "read", filePath: "/file", offset: 5, limit: 9 },
    error: null,
  };
  expect(events.slice(-3)).toEqual([
    { type: "timeline", provider, turnId, item: { ...tool, status: "running" } },
    { type: "timeline", provider, turnId, item: { ...tool, status: "canceled" } },
    { type: "turn_canceled", provider, turnId, reason: "Interrupted after cancel timeout" },
  ]);
  expect(session.describePersistence()).toEqual(persistence);
  await expect(session.startTurn("cannot run here")).rejects.toMatchObject({
    name: "StaleProviderSessionError",
    message: `Provider session ${sessionId} is stale after cancel timeout retirement`,
  });
  await session.close();
  expect(child.terminations).toHaveLength(1);
  expect(child.closedSessions).toEqual([]);

  const resumedIds: string[] = [];
  const replacement = new MemoryChild(capabilities, (peer) => ({
    async unstable_resumeSession(request) {
      resumedIds.push(request.sessionId);
      return {};
    },
    async prompt() {
      await notify(peer, answer("resumed"));
      return { stopReason: "end_turn" };
    },
  }));
  const restored = await acp.resumeSession(persistence);
  onTestFinished(() => restored.close());
  expect(resumedIds).toEqual([sessionId]);
  await expect(history(restored)).resolves.toEqual([]);
  await expect(restored.run("continue", { clientMessageId })).resolves.toEqual({
    sessionId,
    finalText: "resumed",
    timeline: [
      { type: "user_message", text: "continue", messageId: clientMessageId, clientMessageId },
      { type: "assistant_message", text: "resumed", messageId: assistantId },
    ],
  });
  await restored.close();
  expect(replacement.closedSessions).toEqual([sessionId]);
  expect(replacement.terminations).toEqual([normalStop]);
});

test("a rejected load keeps its protocol error despite cleanup failure, and a later history-only resume retries timed-out release", async () => {
  const acp = client();
  const capabilities = { ...closable, loadSession: true };
  const closing: string[] = [];
  const rejected = new MemoryChild(capabilities, (peer) => ({
    async loadSession() {
      await notify(peer, user("incomplete replay"));
      throw new RequestError(-32602, "Load rejected", { message: "revision not found" });
    },
    async unstable_closeSession(request) {
      closing.push(request.sessionId);
      throw new RequestError(-32000, "already discarded");
    },
  }));
  await expect(acp.resumeSession(handle)).rejects.toMatchObject({
    name: "ACPRequestError",
    code: -32602,
    message: "Load rejected: revision not found",
  });
  expect(closing).toEqual([sessionId]);
  expect(rejected.terminations).toEqual([normalStop]);
  expect(rejected.peer.signal.aborted).toBe(true);
  const recovered = new MemoryChild(capabilities, (peer) => ({
    async loadSession() {
      await notify(peer, user("valid replay"));
      return {};
    },
  }));
  recovered.timeOutOnce = true;
  const session = await acp.resumeSession(handle, undefined, undefined, { purpose: "history" });
  onTestFinished(() => session.close());
  expect(recovered.terminations).toEqual([normalStop]);
  expect(recovered.peer.signal.aborted).toBe(false);
  await expect(history(session)).resolves.toEqual([
    {
      type: "timeline",
      provider,
      item: { type: "user_message", text: "valid replay", messageId: clientMessageId },
    },
  ]);
  await expect(history(session)).resolves.toEqual([]);
  await session.close();
  await session.close();
  expect(recovered.closedSessions).toEqual([sessionId]);
  expect(recovered.terminations).toEqual([normalStop, normalStop]);
  expect(recovered.peer.signal.aborted).toBe(true);
});

test("import probes cache only successful revisioned previews, retry partial load errors and skip empty conversations", async () => {
  const acp = client();
  const capabilities = { loadSession: true, sessionCapabilities: { list: {}, close: {} } };
  const updated = "2026-12-28T13:00:00.000Z";
  const attempts: string[] = [];
  function probe(revision: string, failLoad: boolean) {
    return new MemoryChild(capabilities, (peer) => ({
      async listSessions({ cursor }) {
        if (!cursor)
          return {
            sessions: [
              { sessionId: "empty", cwd, updatedAt: timestamp },
              { sessionId, cwd, title: "Work", updatedAt: revision },
            ],
            nextCursor: "page2",
          };
        if (cursor !== "page2") throw new Error("wrong cursor");
        return { sessions: [{ sessionId: "partial", cwd, updatedAt: timestamp }] };
      },
      async loadSession({ sessionId: id }) {
        attempts.push(id);
        await notify(peer, { sessionUpdate: "session_info_update", title: id }, id);
        if (id === "empty") return {};
        if (id === "partial") {
          await notify(peer, user(failLoad ? "unfinished" : "retried"), id);
          if (failLoad) throw new RequestError(-32001, "retry later");
          return {};
        }
        await notify(peer, user("   review\n"));
        await notify(peer, user("   this  "));
        await notify(peer, user("outside"), "unrelated");
        await notify(
          peer,
          user(revision === timestamp ? "first revision" : "second revision", assistantId),
        );
        return {};
      },
    }));
  }
  const work = {
    providerHandleId: sessionId,
    cwd,
    title: "Work",
    firstPromptPreview: "review this",
    lastPromptPreview: "first revision",
    lastActivityAt: new Date(timestamp),
  };
  const partial = {
    providerHandleId: "partial",
    cwd,
    title: null,
    firstPromptPreview: null,
    lastPromptPreview: null,
    lastActivityAt: new Date(timestamp),
  };
  const first = probe(timestamp, true);
  await expect(acp.listImportableSessions({ cwd, limit: 2 })).resolves.toEqual([work, partial]);
  expect(first.closedSessions).toEqual(["empty", sessionId, "partial"]);
  const second = probe(timestamp, false);
  const retry = { ...partial, firstPromptPreview: "retried", lastPromptPreview: "retried" };
  await expect(acp.listImportableSessions({ cwd, limit: 2 })).resolves.toEqual([work, retry]);
  expect(second.closedSessions).toEqual(["partial"]);
  const third = probe(updated, false);
  await expect(acp.listImportableSessions({ cwd, limit: 2 })).resolves.toEqual([
    { ...work, lastActivityAt: new Date(updated), lastPromptPreview: "second revision" },
    retry,
  ]);
  expect(third.closedSessions).toEqual([sessionId]);
  expect(attempts).toEqual(["empty", sessionId, "partial", "partial", sessionId]);
  await Promise.all([first.peer.closed, second.peer.closed, third.peer.closed]);
  for (const child of [first, second, third]) {
    expect(child.terminations).toEqual([
      { ...normalStop, ownsProcessGroup: process.platform !== "win32" },
    ]);
    expect(child.peer.signal.aborted).toBe(true);
  }
});
