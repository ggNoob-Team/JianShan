import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { z } from "zod";
import { createTempDir } from "../../../../test-utils/temp-dir.js";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import type { AgentSession, AgentSessionConfig, AgentStreamEvent } from "../../agent-sdk-types.js";
import { runProviderRefreshWithDeadline } from "../../provider-refresh-deadline.js";
import { PiRpcAgentClient, PiRpcAgentSession } from "./agent.js";
import type { PiRuntime, PiRuntimeSession, PiStartSessionInput } from "./runtime.js";
import type { PiAgentSessionEvent, PiRuntimeEvent, PiSessionState } from "./rpc-types.js";
import { readPiTranscript } from "./transcript.js";

const provider = "pi";
const sessionId = "pi-offline-session";
const model = { provider: "offline", id: "model", input: ["text", "image"] };
const baseConfig = { provider, cwd: "/offline/project", model: "offline/model" };
const stored = {
  provider,
  sessionId,
  nativeHandle: "/offline/session.jsonl",
  metadata: { cwd: baseConfig.cwd },
};

function latch() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
function unexpected(): never {
  throw new Error("Unexpected Pi SDK operation");
}

class PiPort implements PiRuntimeSession {
  readonly environment = {};
  readonly listeners = new Set<(frame: PiRuntimeEvent) => void>();
  readonly state: PiSessionState = {
    sessionId,
    sessionFile: stored.nativeHandle,
    model,
    thinkingLevel: "medium",
    isStreaming: false,
    isCompacting: false,
    pendingMessageCount: 0,
    messageCount: 0,
  };
  readonly getState = vi.fn<PiRuntimeSession["getState"]>(async () => this.state);
  readonly getCommands = vi.fn<PiRuntimeSession["getCommands"]>().mockResolvedValue([]);
  readonly getHistory = vi.fn<PiRuntimeSession["getHistory"]>(unexpected);
  readonly getSessionStats = vi.fn<PiRuntimeSession["getSessionStats"]>().mockResolvedValue({});
  readonly getAvailableModels = vi.fn<PiRuntimeSession["getAvailableModels"]>(unexpected);
  readonly setModel = vi.fn<PiRuntimeSession["setModel"]>(unexpected);
  readonly setThinkingLevel = vi.fn<PiRuntimeSession["setThinkingLevel"]>(unexpected);
  readonly prompt = vi.fn<PiRuntimeSession["prompt"]>().mockResolvedValue({ agentInvoked: true });
  readonly steer = vi.fn<PiRuntimeSession["steer"]>().mockResolvedValue(undefined);
  readonly respondToExtensionUiRequest = vi.fn<PiRuntimeSession["respondToExtensionUiRequest"]>();
  readonly clearQueue = vi.fn<PiRuntimeSession["clearQueue"]>().mockResolvedValue(undefined);
  readonly abort = vi.fn<PiRuntimeSession["abort"]>().mockResolvedValue(undefined);
  readonly close = vi.fn<PiRuntimeSession["close"]>(async () => {
    this.listeners.clear();
  });
  readonly request = unexpected;
  readonly sendRawFrame = unexpected;
  readonly cancelExtensionUiRequest = unexpected;
  readonly compact = unexpected;
  readonly setAutoCompaction = unexpected;
  onEvent(listener: (event: PiRuntimeEvent) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  emit(
    event:
      | PiAgentSessionEvent
      | Extract<
          PiRuntimeEvent,
          { type: "extension_ui_request" | "command_output" | "process_exit" }
        >,
  ) {
    for (const listener of this.listeners) listener(event);
  }
  notify(marker: string, payload: object) {
    this.emit({
      type: "extension_ui_request",
      id: "notification",
      method: "notify",
      message: `${marker} ${JSON.stringify(payload)}`,
    });
  }
  submitted(id: string, text: string) {
    this.notify("PASEO_SUBMITTED_USER_ENTRY", { entry: { id, text, parentId: null } });
  }
  text(responseId: string, delta: string) {
    this.emit({
      type: "message_update",
      message: { role: "assistant", responseId, content: [] },
      assistantMessageEvent: { type: "text_delta", delta },
    });
  }
}

function fixture() {
  const startSession = vi.fn<PiRuntime["startSession"]>(unexpected);
  const client = new PiRpcAgentClient({ runtime: { startSession }, logger: createTestLogger() });
  return { client, startSession };
}
function observe(opened: AgentSession) {
  onTestFinished(() => opened.close());
  if (!(opened instanceof PiRpcAgentSession)) throw new Error("Expected Pi RPC session");
  const events: AgentStreamEvent[] = [];
  onTestFinished(
    opened.subscribe((event) => {
      events.push(event);
    }),
  );
  return { session: opened, events };
}
async function interactive() {
  const { client, startSession } = fixture();
  const pi = new PiPort();
  startSession.mockResolvedValueOnce(pi);
  return {
    pi,
    ...observe(
      await client.createSession({ ...baseConfig, providerOptions: { extensionTimeoutMs: 1000 } }),
    ),
  };
}
function extensionFile(launch: PiStartSessionInput) {
  const path = launch.extensionPaths?.[0];
  if (!path) throw new Error("Missing session extension");
  return path;
}
const captureSchema = z
  .object({
    requestId: z.string().uuid(),
    reason: z.string().optional(),
    targetId: z.string().optional(),
  })
  .strict();
function decode(message: string, command: string) {
  const [name, data] = message.split(" ");
  if (name !== command || !data) throw new Error(`Expected ${command}, received ${name}`);
  return captureSchema.parse(JSON.parse(Buffer.from(data, "base64url").toString("utf8")));
}
afterEach(() => {
  vi.useRealTimers();
});

test("import replays the active branch, settles its orphaned tool and retains native identity for an interactive resume", async () => {
  const { client, startSession } = fixture();
  const cwd = await createTempDir("pi-import-a70-");
  const file = join(cwd, "saved.jsonl");
  const rows = [
    { type: "session", id: sessionId, version: 3, cwd, timestamp: "2026-12-28T00:00:00.000Z" },
    { type: "session_info", id: "title", parentId: null, name: "Pinned review" },
    {
      type: "model_change",
      id: "model",
      parentId: "title",
      provider: "offline",
      modelId: "recorded",
    },
    { type: "thinking_level_change", id: "level", parentId: "model", thinkingLevel: "high" },
    {
      type: "message",
      id: "abandoned",
      parentId: "level",
      message: { role: "user", content: "not on this branch" },
    },
    {
      type: "message",
      id: "entry",
      parentId: "level",
      message: { role: "user", content: "inspect" },
    },
    {
      type: "message",
      id: "assistant",
      parentId: "entry",
      message: {
        role: "assistant",
        responseId: "reply",
        content: [
          { type: "thinking", thinking: "Inspect file" },
          {
            type: "toolCall",
            id: "read-1",
            name: "read",
            arguments: { path: "README.md", offset: 4, limit: 2 },
          },
        ],
      },
    },
  ];
  const transcript = rows.map((row) => JSON.stringify(row)).join("\n");
  await writeFile(file, transcript);
  const pi = new PiPort();
  pi.state.sessionFile = file;
  pi.getAvailableModels.mockResolvedValueOnce([model]);
  pi.getHistory.mockResolvedValueOnce(readPiTranscript(transcript));
  pi.getSessionStats.mockResolvedValueOnce({ toolCalls: 1 });
  pi.prompt.mockImplementationOnce(async (message) => {
    const capture = decode(message, "/paseo_capture_entries");
    expect(capture.reason).toBe("history");
    pi.notify("PASEO_ENTRY_CAPTURE", {
      requestId: capture.requestId,
      treeEntries: [{ id: "entry", text: "inspect", parentId: "level" }],
    });
    return {};
  });
  startSession.mockResolvedValueOnce(pi);
  const result = await client.importSession(
    { providerHandleId: file, cwd },
    { config: { ...baseConfig }, storedConfig: { ...baseConfig } },
  );
  const { session } = observe(result.session);
  const launch = startSession.mock.calls[0]?.[0];
  if (!launch) throw new Error("missing import launch");
  expect(launch).toMatchObject({ cwd, session: file, thinkingOptionId: "high" });
  expect(launch.model).toBeUndefined();
  expect(result.config).toEqual({
    provider,
    cwd,
    model: "offline/recorded",
    title: "Pinned review",
    thinkingOptionId: "high",
  });
  expect(result.persistence).toEqual({
    provider,
    sessionId,
    nativeHandle: file,
    metadata: {
      provider,
      cwd,
      title: "Pinned review",
      model: "offline/model",
      thinkingOptionId: "medium",
    },
  });
  expect(pi.setModel.mock.calls).toEqual([]);
  const detail = { type: "read", filePath: "README.md", offset: 4, limit: 2 };
  const tool = { type: "tool_call", name: "read", callId: "read-1" };
  expect(result.timeline).toEqual([
    { item: { type: "user_message", text: "inspect", messageId: "entry" } },
    { item: { type: "reasoning", text: "Inspect file" } },
    { item: { ...tool, status: "running", detail, error: null } },
    {
      item: {
        ...tool,
        status: "failed",
        detail: { ...detail, content: "Interrupted" },
        error: "Interrupted",
      },
    },
  ]);
  expect(result.sessionMetrics).toEqual([{ label: "Tool calls", value: "1" }]);
  expect(pi.close.mock.calls).toEqual([]);
  await expect(session.canStopRuntime()).resolves.toBe(true);
  expect(existsSync(extensionFile(launch))).toBe(true);
  await session.close();
  expect(existsSync(extensionFile(launch))).toBe(false);
  expect(pi.close).toHaveBeenCalledTimes(1);
  await expect(readFile(file, "utf8")).resolves.toBe(transcript);
});

test("rewind distinguishes missing targets from navigation errors and rejects late replies without losing the next request", async () => {
  const { session, pi, events } = await interactive();
  const entry = { id: "target", text: "old input", parentId: "root" };
  const requests: string[] = [];
  const capture = async (message: string) => {
    const { requestId, reason } = decode(message, "/paseo_capture_entries");
    expect(reason).toBe("rewind");
    requests.push(requestId);
    pi.notify("PASEO_ENTRY_CAPTURE", { requestId, treeEntries: [entry, { id: "invalid" }, null] });
    return {};
  };
  pi.prompt.mockImplementationOnce(capture);
  await expect(session.revertConversation({ messageId: "invalid" })).rejects.toMatchObject({
    name: "RewindNotAppliedError",
    message: "Pi rewind target invalid was not found in captured tree entries",
  });
  expect(pi.prompt).toHaveBeenCalledTimes(1);
  pi.prompt.mockImplementationOnce(capture).mockImplementationOnce(async (message) => {
    const { requestId, targetId } = decode(message, "/paseo_tree");
    expect(targetId).toBe(entry.id);
    requests.push(requestId);
    pi.notify("PASEO_COMMAND_RESULT", { requestId, ok: false, error: "branch locked" });
    return {};
  });
  await expect(session.revertConversation({ messageId: entry.id })).rejects.toMatchObject({
    name: "Error",
    message: "branch locked",
  });
  await expect(session.canStopRuntime()).resolves.toBe(true);
  const sent = latch();
  pi.prompt.mockImplementationOnce(capture).mockImplementationOnce(async (message) => {
    const { requestId, targetId } = decode(message, "/paseo_tree");
    expect(targetId).toBe(entry.id);
    requests.push(requestId);
    sent.release();
    return {};
  });
  const retry = session.revertConversation({ messageId: entry.id });
  await sent.promise;
  expect(new Set(requests).size).toBe(5);
  pi.notify("PASEO_COMMAND_RESULT", { requestId: requests[2], ok: false, error: "late failure" });
  await expect(session.canStopRuntime()).resolves.toBe(false);
  pi.notify("PASEO_COMMAND_RESULT", { requestId: requests[4], ok: true, result: { moved: true } });
  await expect(retry).resolves.toEqual({ kind: "at_target" });
  await expect(session.canStopRuntime()).resolves.toBe(true);
  expect(events).toEqual([]);
});

test("a missing capture times out once and closing during another capture releases the reader and extension file", async () => {
  const { client, startSession } = fixture();
  const pi = new PiPort();
  startSession.mockResolvedValueOnce(pi);
  const { session } = observe(
    await client.resumeSession(stored, { providerOptions: { extensionTimeoutMs: 50 } }),
  );
  const launch = startSession.mock.calls[0]?.[0];
  if (!launch) throw new Error("missing resume launch");
  const path = extensionFile(launch);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const pending = session.streamHistory().next();
  const capture = decode(pi.prompt.mock.calls[0][0], "/paseo_capture_entries");
  const timeout = expect(pending).rejects.toThrow(
    `Pi extension result timed out for request ${capture.requestId}`,
  );
  await vi.advanceTimersByTimeAsync(49);
  await expect(session.canStopRuntime()).resolves.toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await timeout;
  await expect(session.canStopRuntime()).resolves.toBe(true);
  const waiting = session.streamHistory().next();
  const rejected = expect(waiting).rejects.toThrow("Pi session closed");
  pi.notify("PASEO_ENTRY_CAPTURE", { requestId: capture.requestId, treeEntries: [] });
  await expect(session.canStopRuntime()).resolves.toBe(false);
  await session.close();
  await rejected;
  expect(vi.getTimerCount()).toBe(0);
  expect(pi.getHistory.mock.calls).toEqual([]);
  expect(pi.close).toHaveBeenCalledTimes(1);
  expect(existsSync(path)).toBe(false);
});

test("tool updates preserve their arguments through a corrected permission response, a rejected prompt and a fresh turn", async () => {
  const { pi, session, events } = await interactive();
  const { turnId } = await session.startTurn("inspect", { clientMessageId: "review" });
  pi.emit({ type: "turn_start" });
  pi.submitted("entry", "inspect");
  pi.emit({
    type: "tool_execution_start",
    toolName: "read",
    toolCallId: "file",
    args: { path: "notes.txt", offset: 3, limit: 2 },
  });
  pi.emit({
    type: "extension_ui_request",
    method: "select",
    id: "scope",
    title: "Read scope",
    options: ["Selection", "Whole file"],
  });
  const permission = session.getPendingPermissions();
  expect(permission).toMatchObject([
    {
      id: "scope",
      kind: "question",
      title: "Read scope",
      input: {
        questions: [
          { question: "Read scope", options: [{ label: "Selection" }, { label: "Whole file" }] },
        ],
      },
    },
  ]);
  await expect(
    session.respondToPermission("scope", { behavior: "allow", selectedActionId: "all" }),
  ).rejects.toMatchObject({
    name: "PiPermissionResponseError",
    message: expect.stringContaining('selectedActionId "all" is not an offered option'),
  });
  expect(session.getPendingPermissions()).toEqual(permission);
  expect(pi.respondToExtensionUiRequest.mock.calls).toEqual([]);
  const resolution = { behavior: "allow", selectedActionId: "Selection" } satisfies Parameters<
    PiRpcAgentSession["respondToPermission"]
  >[1];
  await session.respondToPermission("scope", resolution);
  await expect(session.respondToPermission("scope", resolution)).rejects.toThrow(
    "No pending permission request with id 'scope'",
  );
  expect(pi.respondToExtensionUiRequest.mock.calls).toEqual([["scope", { value: "Selection" }]]);
  pi.emit({
    type: "tool_execution_update",
    toolCallId: "file",
    toolName: "read",
    partialResult: { text: "first" },
  });
  pi.emit({
    type: "tool_execution_end",
    toolCallId: "file",
    toolName: "read",
    result: { text: "first\nsecond" },
  });
  pi.emit({
    type: "tool_execution_update",
    toolCallId: "file",
    toolName: "read",
    partialResult: { text: "stale" },
  });
  const detail = { type: "read", filePath: "notes.txt", offset: 3, limit: 2 };
  const tool = { type: "tool_call", callId: "file", name: "read", error: null };
  const frame = { provider, turnId, type: "timeline" };
  expect(events).toEqual([
    { provider, turnId, type: "turn_started" },
    {
      ...frame,
      item: {
        type: "user_message",
        messageId: "entry",
        clientMessageId: "review",
        text: "inspect",
      },
    },
    { ...frame, item: { ...tool, status: "running", detail } },
    { type: "permission_requested", provider, turnId, request: permission[0] },
    { type: "permission_resolved", provider, turnId, requestId: "scope", resolution },
    { ...frame, item: { ...tool, status: "running", detail: { ...detail, content: "first" } } },
    {
      ...frame,
      item: { ...tool, status: "completed", detail: { ...detail, content: "first\nsecond" } },
    },
  ]);
  pi.emit({ type: "agent_end", willRetry: false, messages: [] });
  await expect(session.canStopRuntime()).resolves.toBe(false);
  pi.emit({ type: "agent_settled" });
  expect(events.at(-1)).toMatchObject({ type: "turn_completed", provider, turnId });
  pi.prompt.mockRejectedValueOnce(new Error("temporary Pi failure"));
  await expect(session.run("retry")).rejects.toThrow("temporary Pi failure");
  expect(events.at(-1)).toMatchObject({
    type: "turn_failed",
    error: "temporary Pi failure",
    provider,
  });
  await expect(session.canStopRuntime()).resolves.toBe(true);
  pi.prompt.mockImplementationOnce(async () => {
    pi.emit({ type: "turn_start" });
    pi.submitted("retry-entry", "retry again");
    pi.text("reply", "recovered");
    pi.emit({ type: "agent_end", messages: [] });
    return { agentInvoked: true };
  });
  await expect(session.run("retry again", { clientMessageId: "retry-id" })).resolves.toEqual({
    sessionId,
    finalText: "recovered",
    timeline: [
      {
        type: "user_message",
        messageId: "retry-entry",
        clientMessageId: "retry-id",
        text: "retry again",
      },
      { type: "assistant_message", text: "recovered", messageId: "reply" },
    ],
  });
});

test("an old steer acknowledgment cannot clear the next turn's permission or claim its submission", async () => {
  const { session, pi, events } = await interactive();
  const first = await session.startTurn("first");
  pi.emit({ type: "turn_start" });
  const started = latch();
  const answer = latch();
  pi.steer.mockImplementationOnce(async () => {
    started.release();
    await answer.promise;
  });
  const steer = session.steerActiveTurn("amend", {
    expectedTurnId: first.turnId,
    clientMessageId: "old",
    clearPendingPermissions: true,
  });
  await started.promise;
  await session.interrupt();
  expect(pi.clearQueue).toHaveBeenCalledTimes(1);
  expect(pi.abort).toHaveBeenCalledTimes(1);
  expect(events.at(-1)).toEqual({
    provider,
    turnId: first.turnId,
    type: "turn_canceled",
    reason: "interrupted",
  });
  const next = await session.startTurn("amend", { clientMessageId: "new" });
  expect(next.turnId).not.toBe(first.turnId);
  pi.emit({ type: "turn_start" });
  pi.emit({
    type: "extension_ui_request",
    id: "new-question",
    method: "input",
    title: "Feedback",
    placeholder: "Optional comment",
  });
  answer.release();
  await expect(steer).resolves.toEqual({ status: "unavailable" });
  expect(pi.respondToExtensionUiRequest.mock.calls).toEqual([]);
  expect(session.getPendingPermissions()).toMatchObject([
    {
      id: "new-question",
      title: "Optional comment",
      input: { questions: [{ allowEmpty: true, dismissLabel: "Skip" }] },
    },
  ]);
  pi.submitted("entry-new", "amend");
  await expect(
    session.steerActiveTurn("use latest", {
      expectedTurnId: next.turnId,
      clientMessageId: "accepted",
      clearPendingPermissions: true,
    }),
  ).resolves.toEqual({ status: "accepted" });
  expect(pi.respondToExtensionUiRequest.mock.calls).toEqual([
    ["new-question", { cancelled: true }],
  ]);
  expect(session.getPendingPermissions()).toEqual([]);
  pi.submitted("entry-steer", "use latest");
  expect(events.slice(-3)).toEqual([
    {
      provider,
      turnId: next.turnId,
      type: "timeline",
      item: { type: "user_message", clientMessageId: "new", messageId: "entry-new", text: "amend" },
    },
    {
      provider,
      turnId: next.turnId,
      type: "permission_resolved",
      requestId: "new-question",
      resolution: {
        behavior: "deny",
        message: "The user answered with a message instead of approving. Their message follows.",
      },
    },
    {
      provider,
      turnId: next.turnId,
      type: "timeline",
      item: {
        type: "user_message",
        clientMessageId: "accepted",
        messageId: "entry-steer",
        text: "use latest",
      },
    },
  ]);
  pi.emit({ type: "agent_end", messages: [] });
  expect(events.at(-1)).toMatchObject({ type: "turn_completed", provider, turnId: next.turnId });
  await expect(session.canStopRuntime()).resolves.toBe(true);
});

test("a failed queue clear keeps ownership, then a rejected abort reports the settled failure exactly once and permits retry", async () => {
  const { session, pi, events } = await interactive();
  const { turnId } = await session.startTurn("build");
  pi.emit({ type: "turn_start" });
  pi.clearQueue.mockRejectedValueOnce(new Error("queue locked"));
  await expect(session.interrupt()).rejects.toThrow("queue locked");
  expect(pi.abort.mock.calls).toEqual([]);
  await expect(session.startTurn("overlap")).rejects.toThrow("A Pi turn is already active");
  const reached = latch();
  const finish = latch();
  pi.abort.mockImplementationOnce(async () => {
    reached.release();
    await finish.promise;
    throw new Error("abort lost");
  });
  const stop = session.interrupt();
  await reached.promise;
  const canRetire = pi.abort.mock.calls[0]?.[0];
  if (!canRetire) throw new Error("Missing retirement guard");
  expect(canRetire()).toBe(true);
  pi.emit({
    type: "agent_end",
    willRetry: false,
    messages: [
      {
        role: "assistant",
        stopReason: "error",
        provider: "offline",
        model: "model",
        responseId: "reply",
        content: [{ type: "text", text: "partial" }],
        errorMessage: "quota",
      },
    ],
  });
  pi.emit({ type: "agent_settled" });
  expect(events).toEqual([{ type: "turn_started", provider, turnId }]);
  finish.release();
  await expect(stop).rejects.toThrow("abort lost");
  expect(canRetire()).toBe(false);
  pi.emit({ type: "agent_settled" });
  expect(events).toEqual([
    { type: "turn_started", provider, turnId },
    {
      type: "turn_failed",
      provider,
      turnId,
      error: 'quota (stopReason=error, model=offline/model, responseId=reply, partial="partial")',
    },
  ]);
  await expect(session.canStopRuntime()).resolves.toBe(true);
  const retry = await session.startTurn("again");
  pi.emit({ type: "turn_start" });
  expect(canRetire()).toBe(false);
  pi.emit({ type: "agent_end", messages: [] });
  expect(events.at(-1)).toEqual({
    type: "turn_completed",
    turnId: retry.turnId,
    provider,
    metrics: [],
  });
});

test("a process exit rejects in-flight tree capture and the active turn, then the persistence handle opens a replacement", async () => {
  const { client, startSession } = fixture();
  const old = new PiPort();
  const replacement = new PiPort();
  startSession.mockResolvedValueOnce(old).mockResolvedValueOnce(replacement);
  const { session, events } = observe(await client.createSession({ ...baseConfig }));
  const handle = session.describePersistence();
  if (!handle) throw new Error("missing persistence handle");
  const { turnId } = await session.startTurn("work");
  old.emit({ type: "turn_start" });
  old.text("response", "partial");
  const capture = session.streamHistory().next();
  const rejected = expect(capture).rejects.toThrow("Pi crashed");
  old.emit({ type: "process_exit", error: "Pi crashed" });
  await rejected;
  expect(events).toEqual([
    { type: "turn_started", provider, turnId },
    {
      type: "timeline",
      provider,
      turnId,
      item: { type: "assistant_message", text: "partial", messageId: "response" },
    },
    { type: "turn_failed", provider, turnId, error: "Pi crashed" },
  ]);
  await expect(session.startTurn("again")).rejects.toThrow(
    "Pi process exited. Reload agent before sending another message.",
  );
  await expect(session.canStopRuntime()).resolves.toBe(true);
  expect(old.getHistory.mock.calls).toEqual([]);
  expect(old.getState).toHaveBeenCalledTimes(1);
  await session.close();
  await session.close();
  expect(old.close).toHaveBeenCalledTimes(1);
  const { session: restored } = observe(await client.resumeSession(handle));
  expect(startSession.mock.calls[1][0].session).toBe(stored.nativeHandle);
  expect(restored.describePersistence()).toEqual(handle);
  replacement.prompt.mockImplementationOnce(async () => {
    replacement.emit({ type: "command_output", text: "  \u001b[32mrestored\u001b[0m " });
    return { agentInvoked: false };
  });
  await expect(restored.run("/summary", { clientMessageId: "retry" })).resolves.toEqual({
    sessionId,
    finalText: "restored",
    timeline: [
      { type: "user_message", text: "/summary", clientMessageId: "retry" },
      { type: "assistant_message", text: "restored" },
    ],
  });
});

test("failed settings writes do not replace persistence and later successful writes persist only Pi's accepted values", async () => {
  const { session, pi } = await interactive();
  const original = session.describePersistence();
  expect(original).toEqual({
    ...stored,
    metadata: { ...stored.metadata, model: "offline/model", thinkingOptionId: "medium" },
  });
  await expect(session.setModel("no-provider")).rejects.toThrow(
    "Pi model id must include a provider: no-provider",
  );
  expect(pi.setModel.mock.calls).toEqual([]);
  pi.setModel.mockRejectedValueOnce(new Error("model unavailable"));
  await expect(session.setModel("offline/missing")).rejects.toThrow("model unavailable");
  pi.setThinkingLevel.mockRejectedValueOnce(new Error("settings locked"));
  await expect(session.setThinkingOption("high")).rejects.toThrow("settings locked");
  expect(session.describePersistence()).toEqual(original);
  const accepted = { provider: "offline", id: "canonical" };
  pi.setModel.mockResolvedValueOnce(accepted);
  pi.getState.mockResolvedValueOnce({ ...pi.state, model: accepted, thinkingLevel: "low" });
  await expect(session.setModel("offline:alias")).resolves.toEqual({ model: "offline/canonical" });
  expect(pi.setModel.mock.calls).toEqual([
    ["offline", "missing"],
    ["offline", "alias"],
  ]);
  expect(session.describePersistence()?.metadata).toEqual({
    cwd: baseConfig.cwd,
    model: "offline/canonical",
    thinkingOptionId: "low",
  });
  pi.setThinkingLevel.mockResolvedValueOnce(undefined);
  pi.getState.mockResolvedValue({ ...pi.state, model: accepted, thinkingLevel: "high" });
  await session.setThinkingOption("max");
  expect(pi.setThinkingLevel.mock.calls).toEqual([["high"], ["max"]]);
  await expect(session.getRuntimeInfo()).resolves.toEqual({
    provider,
    sessionId,
    model: "offline/canonical",
    thinkingOptionId: "high",
    modeId: null,
  });
  expect(session.describePersistence()?.metadata).toEqual({
    cwd: baseConfig.cwd,
    model: "offline/canonical",
    thinkingOptionId: "high",
  });
  await session.close();
  expect(pi.close).toHaveBeenCalledTimes(1);
});

test("an adapter that contradicts its own launch flags releases all temporary files before a clean built-in MCP resume", async () => {
  const { client, startSession } = fixture();
  const cwd = await createTempDir("pi-mcp-a70-");
  const config: AgentSessionConfig = {
    provider,
    cwd,
    mcpServers: { notes: { type: "stdio", command: "offline-only", args: ["notes"] } },
  };
  const context = { env: { PI_CODING_AGENT_DIR: cwd } };
  const discovery = new PiPort();
  const adapter = new PiPort();
  const rejected = new PiPort();
  const inconsistent = new PiPort();
  const builtin = new PiPort();
  discovery.getCommands.mockResolvedValue([
    { name: "mcp:1", source: "extension", sourceInfo: { path: "pi-mcp-adapter" } },
  ]);
  rejected.getState.mockRejectedValueOnce(new Error("Unknown option: --mcp-config"));
  inconsistent.getCommands.mockResolvedValue([{ name: "mcp", source: "extension" }]);
  builtin.getCommands.mockResolvedValue([
    { name: "mcp", source: "extension", sourceInfo: { path: "builtin:mcp" } },
  ]);
  startSession
    .mockResolvedValueOnce(discovery)
    .mockResolvedValueOnce(adapter)
    .mockResolvedValueOnce(rejected)
    .mockResolvedValueOnce(inconsistent)
    .mockResolvedValueOnce(builtin);
  const initial = await client.createSession(config, context);
  onTestFinished(() => initial.close());
  const handle = initial.describePersistence();
  if (!handle) throw new Error("missing adapter persistence");
  const configFile = startSession.mock.calls[1][0].mcpConfigPath;
  if (!configFile) throw new Error("missing MCP configuration");
  expect(JSON.parse(await readFile(configFile, "utf8"))).toEqual({
    mcpServers: { notes: { command: "offline-only", args: ["notes"] } },
  });
  await initial.close();
  expect(existsSync(configFile)).toBe(false);
  await expect(client.resumeSession(handle, config, context)).rejects.toThrow(
    "Pi reported pi-mcp-adapter after rejecting --mcp-config as an unknown option",
  );
  expect(
    startSession.mock.calls.map(([launch]) => [launch.session, !!launch.mcpConfigPath]),
  ).toEqual([
    [undefined, false],
    [undefined, true],
    [stored.nativeHandle, true],
    [stored.nativeHandle, false],
  ]);
  const failedFile = startSession.mock.calls[2][0].mcpConfigPath;
  if (!failedFile) throw new Error("expected a hinted launch");
  expect(existsSync(failedFile)).toBe(false);
  expect(startSession.mock.calls.map(([launch]) => existsSync(extensionFile(launch)))).toEqual([
    false,
    false,
    false,
    false,
  ]);
  expect(
    [discovery, adapter, rejected, inconsistent].map((port) => port.close.mock.calls.length),
  ).toEqual([1, 1, 1, 1]);
  const restored = await client.resumeSession(handle, config, context);
  onTestFinished(() => restored.close());
  expect(startSession).toHaveBeenCalledTimes(5);
  const finalLaunch = startSession.mock.calls[4][0];
  expect(finalLaunch.mcpConfigPath).toBeUndefined();
  expect(restored.capabilities.supportsMcpServers).toBe(true);
  expect(existsSync(extensionFile(finalLaunch))).toBe(true);
  await restored.close();
  expect(existsSync(extensionFile(finalLaunch))).toBe(false);
  expect(builtin.close).toHaveBeenCalledTimes(1);
});

test("canceling discovery during startup closes the late runtime just once; the next catalog chooses the remaining lower reasoning level", async () => {
  const { client, startSession } = fixture();
  const controller = new AbortController();
  const release = latch();
  const opening = latch();
  const late = new PiPort();
  startSession.mockImplementationOnce(async () => {
    opening.release();
    await release.promise;
    return late;
  });
  const pending = runProviderRefreshWithDeadline({
    label: "Pi discovery",
    timeoutMs: 10000,
    signal: controller.signal,
    operation: (context) =>
      client.fetchCatalog({ scope: "workspace", cwd: baseConfig.cwd, force: true }, context),
  });
  await opening.promise;
  const reason = new Error("caller canceled");
  controller.abort(reason);
  release.release();
  await expect(pending).rejects.toBe(reason);
  expect(late.close).toHaveBeenCalledTimes(1);
  expect(late.getAvailableModels.mock.calls).toEqual([]);
  const next = new PiPort();
  next.getAvailableModels.mockResolvedValueOnce([
    {
      ...model,
      name: "Offline Model",
      reasoning: true,
      thinkingLevelMap: { off: null, minimal: null, medium: null, high: null },
    },
    { provider: "local", id: "basic", reasoning: false },
  ]);
  startSession.mockResolvedValueOnce(next);
  await expect(
    client.fetchCatalog({ scope: "workspace", cwd: baseConfig.cwd, force: true }),
  ).resolves.toEqual({
    modes: [],
    models: [
      {
        id: "offline/model",
        provider,
        label: "Offline Model",
        description: "offline/model",
        metadata: { provider: "offline", modelId: "model" },
        isDefault: true,
        defaultThinkingOptionId: "low",
        thinkingOptions: [
          { id: "low", label: "Low", description: "Faster reasoning", isDefault: true },
        ],
      },
      {
        id: "local/basic",
        provider,
        label: "basic",
        description: "local/basic",
        metadata: { provider: "local", modelId: "basic" },
      },
    ],
  });
  expect(next.getAvailableModels.mock.calls).toEqual([[null]]);
  expect(next.close).toHaveBeenCalledTimes(1);
});
