import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate as nextTask } from "node:timers/promises";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { createTempDir } from "../../../../test-utils/temp-dir.js";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import type { AgentSession, AgentStreamEvent } from "../../agent-sdk-types.js";
import { OmpAgentClient, OmpAgentSession, type OmpNoTurnScheduler } from "./agent.js";
import type { OmpRuntime, OmpRuntimeSession } from "./runtime.js";
import type { OmpRuntimeEvent, OmpSessionState } from "./rpc-types.js";

const provider = "omp";
const cwd = "/offline/project";
const config = { provider, cwd, modeId: "ask" };
const settled = { isSettled: true, hasPendingAsyncWork: false };

function unexpected(): never {
  throw new Error("Unscripted OMP runtime operation");
}

// Script only the SDK replies. OmpAgentClient owns launch selection, recovery and turn state.
class RuntimePort implements OmpRuntimeSession {
  readonly environment = {};
  readonly state: OmpSessionState;
  readonly listeners = new Set<(event: OmpRuntimeEvent) => void>();
  constructor(overrides: Partial<OmpSessionState> = {}) {
    this.state = {
      sessionId: "offline-session",
      sessionFile: "/offline/project/session.jsonl",
      isStreaming: false,
      isCompacting: false,
      messageCount: 0,
      queuedMessageCount: 0,
      autoCompactionEnabled: true,
      ...settled,
      ...overrides,
    };
  }
  onEvent(receive: (event: OmpRuntimeEvent) => void) {
    this.listeners.add(receive);
    return () => {
      this.listeners.delete(receive);
    };
  }
  emit(frame: OmpRuntimeEvent) {
    for (const receive of this.listeners) receive(frame);
  }
  acceptPrompt(content: string, entryId: string) {
    this.emit({ type: "message_end", message: { role: "user", content, entryId } });
  }
  streamAssistantText(delta: string, responseId: string) {
    this.emit({
      type: "message_update",
      message: { role: "assistant", responseId },
      assistantMessageEvent: { type: "text_delta", delta },
    });
  }
  finishTurn() {
    this.emit({ type: "agent_end", messages: [{ role: "assistant", content: [] }] });
  }
  readonly getState = vi.fn<OmpRuntimeSession["getState"]>(async () => this.state);
  readonly prompt = vi.fn<OmpRuntimeSession["prompt"]>().mockResolvedValue({});
  readonly getAvailableModels = vi
    .fn<OmpRuntimeSession["getAvailableModels"]>()
    .mockResolvedValue([]);
  readonly abort = vi.fn<OmpRuntimeSession["abort"]>().mockResolvedValue(undefined);
  readonly steer = vi.fn<OmpRuntimeSession["steer"]>().mockResolvedValue(undefined);
  readonly branch = vi
    .fn<OmpRuntimeSession["branch"]>()
    .mockResolvedValue({ text: "expanded correction" });
  readonly getBranchMessages = vi.fn<OmpRuntimeSession["getBranchMessages"]>(unexpected);
  readonly respondToExtensionUiRequest = vi.fn<OmpRuntimeSession["respondToExtensionUiRequest"]>();
  readonly compact = vi.fn<OmpRuntimeSession["compact"]>().mockResolvedValue(undefined);
  readonly handoff = vi.fn<OmpRuntimeSession["handoff"]>().mockResolvedValue(undefined);
  readonly setAutoCompaction = vi.fn<OmpRuntimeSession["setAutoCompaction"]>(async (enabled) => {
    this.state.autoCompactionEnabled = enabled;
  });
  readonly setModel = vi.fn<OmpRuntimeSession["setModel"]>(unexpected);
  readonly close = vi.fn<OmpRuntimeSession["close"]>().mockResolvedValue(undefined);
  async getCommands() {
    return [{ name: "jobs", subcommands: [{ name: "kill" }] }];
  }
  async getSessionStats() {
    return { cost: 0 };
  }
  async setEventFilter(): ReturnType<OmpRuntimeSession["setEventFilter"]> {
    return { events: null, messageUpdates: "delta" };
  }
  async setSubagentSubscription() {}
  readonly getMessages = unexpected;
  readonly setFastMode = unexpected;
  readonly setThinkingLevel = unexpected;
  readonly setHostTools = unexpected;
  readonly sendHostToolUpdate = unexpected;
  readonly sendHostToolResult = unexpected;
  readonly cancelExtensionUiRequest = unexpected;
}

function fixture(noTurnScheduler?: OmpNoTurnScheduler) {
  const startSession = vi.fn<OmpRuntime["startSession"]>(unexpected);
  const client = new OmpAgentClient({
    runtime: { startSession },
    logger: createTestLogger(),
    noTurnScheduler,
  });
  return { client, startSession };
}

async function interactive(noTurnScheduler?: OmpNoTurnScheduler) {
  const { client, startSession } = fixture(noTurnScheduler);
  const sdk = new RuntimePort();
  startSession.mockResolvedValueOnce(sdk);
  return { ...observe(await client.createSession(config)), sdk, startSession };
}

function observe(session: AgentSession) {
  onTestFinished(() => session.close());
  if (!(session instanceof OmpAgentSession)) throw new Error("Expected an interactive OMP session");
  const events: AgentStreamEvent[] = [];
  const unsubscribe = session.subscribe((event) => {
    events.push(event);
  });
  onTestFinished(unsubscribe);
  return { session, events };
}

function command(session: OmpAgentSession, text: string, events: AgentStreamEvent[]) {
  const action = session.tryHandleOutOfBand(text);
  if (!action) throw new Error(`Not handled by OMP: ${text}`);
  return action.run({
    emit: (event) => {
      events.push(event);
    },
  });
}

function latch() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

test("archived OMP replay retains the bridged tool identity and original handle without acquiring an interactive runtime", async () => {
  const { client, startSession } = fixture();
  const directory = await createTempDir("omp-history-a70-");
  vi.stubEnv("HOME", directory);
  vi.stubEnv("USERPROFILE", directory);
  vi.stubEnv("PI_CODING_AGENT_DIR", directory);
  vi.stubEnv("PI_CONFIG_DIR", ".offline");
  const file = join(directory, "history.jsonl");
  const timestamp = "2026-12-28T10:36:00.000Z";
  const input = { project: "local" };
  const content = [{ type: "text", text: "two tasks" }];
  const rows = [
    { type: "session", id: "root", parentId: null },
    {
      type: "message",
      id: "u1",
      parentId: "root",
      timestamp,
      message: { role: "user", content: "list tasks" },
    },
    {
      type: "message",
      id: "discarded",
      parentId: "u1",
      timestamp,
      message: { role: "assistant", content: [{ type: "text", text: "abandoned branch" }] },
    },
    {
      type: "message",
      id: "tool",
      parentId: "u1",
      timestamp,
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "call", name: "tasks_local", arguments: input }],
      },
    },
    {
      type: "message",
      id: "result",
      parentId: "tool",
      timestamp,
      message: { role: "toolResult", toolCallId: "call", toolName: "tasks_local", content },
    },
    {
      type: "message",
      id: "reply",
      parentId: "result",
      timestamp,
      message: {
        role: "assistant",
        responseId: "answer-2",
        content: [{ type: "text", text: "two tasks" }],
      },
    },
  ];
  await writeFile(file, rows.map((row) => JSON.stringify(row)).join("\n"));
  const mcp = { server: "dashboard", tool: "list_tasks" };
  const handle = {
    provider,
    sessionId: "archived",
    nativeHandle: file,
    metadata: {
      cwd: directory,
      modeId: "ask",
      thinkingOptionId: "high",
      model: "local/original",
      bridgedTools: [["tasks_local", mcp], ["tasks_local", { server: "invalid" }], ["broken"]],
    },
  };
  const session = await client.resumeSession(
    handle,
    { modeId: "write", model: "local/preview" },
    undefined,
    { purpose: "history" },
  );
  onTestFinished(() => session.close());
  expect(session.id).toBe("archived");
  await expect(session.getRuntimeInfo()).resolves.toEqual({
    provider,
    sessionId: "archived",
    model: "local/preview",
    thinkingOptionId: "high",
    modeId: "write",
  });
  await expect(session.getCurrentMode()).resolves.toBe("write");
  expect(session.describePersistence()).toEqual(handle);
  const events: AgentStreamEvent[] = [];
  for await (const event of session.streamHistory()) events.push(event);
  const tool = {
    type: "tool_call",
    name: "dashboard / list_tasks",
    callId: "call",
    mcp,
    error: null,
  };
  expect(events).toEqual([
    ...[
      { type: "user_message", text: "list tasks", messageId: "u1" },
      { ...tool, status: "running", detail: { type: "unknown", input, output: null } },
      {
        ...tool,
        status: "completed",
        detail: { type: "unknown", input, output: { content, details: undefined } },
      },
      { type: "assistant_message", text: "two tasks", messageId: "answer-2" },
    ].map((item) => ({ type: "timeline", provider, timestamp, item })),
    { type: "turn_completed", provider, metrics: [{ label: "Steps", value: "2" }] },
  ]);
  await expect(session.run("write")).rejects.toThrow("OMP history session cannot start a turn");
  await expect(session.startTurn("write")).rejects.toThrow(
    "OMP history session cannot start a turn",
  );
  await expect(session.setMode("full")).rejects.toThrow("OMP history session cannot change mode");
  expect(session.getPendingPermissions()).toEqual([]);
  await expect(session.respondToPermission("old", { behavior: "allow" })).rejects.toThrow(
    "OMP history session has no pending permissions",
  );
  await session.close();
  expect(startSession.mock.calls).toEqual([]);
});

test("resume closes a failed fallback probe, retries on an available model and preserves that choice through a mode replacement", async () => {
  const { client, startSession } = fixture();
  const file = "/offline/recover.jsonl";
  const handle = {
    provider,
    sessionId: "old",
    nativeHandle: file,
    metadata: { cwd, model: "local/removed", modeId: "ask", thinkingOptionId: "high" },
  };
  const startupError = new Error(
    "OMP RPC process exited with code 1: Could not restore model local/removed",
  );
  const failedProbe = new RuntimePort();
  failedProbe.getState.mockRejectedValueOnce(new Error("probe unavailable"));
  startSession.mockRejectedValueOnce(startupError).mockResolvedValueOnce(failedProbe);
  await expect(client.resumeSession(handle)).rejects.toBe(startupError);
  expect(failedProbe.close).toHaveBeenCalledTimes(1);
  const currentModel = { provider: "local", id: "current", input: ["text", "image"] };
  const probe = new RuntimePort();
  probe.getAvailableModels.mockResolvedValueOnce([currentModel]);
  const active = new RuntimePort({
    sessionFile: file,
    sessionId: handle.sessionId,
    model: currentModel,
  });
  startSession
    .mockRejectedValueOnce(startupError)
    .mockResolvedValueOnce(probe)
    .mockResolvedValueOnce(active);
  const { session, events } = observe(
    await client.resumeSession(handle, { model: "local:current" }),
  );
  expect(probe.close).toHaveBeenCalledTimes(1);
  expect(active.close.mock.calls).toEqual([]);
  expect(
    startSession.mock.calls.map(([launch]) => [launch.session, launch.model, launch.noSession]),
  ).toEqual([
    [file, undefined, undefined],
    [undefined, undefined, true],
    [file, undefined, undefined],
    [undefined, undefined, true],
    [file, "local/current", undefined],
  ]);
  const persisted = {
    provider,
    sessionId: active.state.sessionId,
    nativeHandle: file,
    metadata: { cwd, modeId: "ask", thinkingOptionId: "high", model: "local/current" },
  };
  expect(session.describePersistence()).toEqual(persisted);
  active.acceptPrompt("already in history", "old-user");
  active.streamAssistantText("old reply", "old-assistant");
  expect(events).toEqual([]);
  await expect(session.setModel("ambiguous")).rejects.toThrow(
    "OMP model id must include a provider: ambiguous",
  );
  expect(active.setModel.mock.calls).toEqual([]);
  const candidate = new RuntimePort(active.state);
  candidate.getState.mockRejectedValueOnce(new Error("replacement lost"));
  startSession.mockResolvedValueOnce(candidate);
  await expect(session.setMode("write")).rejects.toThrow("replacement lost");
  expect(candidate.close).toHaveBeenCalledTimes(1);
  expect(active.close.mock.calls).toEqual([]);
  expect(active.listeners.size).toBe(1);
  expect(session.describePersistence()).toEqual(persisted);
  const replacement = new RuntimePort(active.state);
  startSession.mockResolvedValueOnce(replacement);
  await session.setMode("write");
  expect(active.close).toHaveBeenCalledTimes(1);
  expect(active.listeners.size).toBe(0);
  expect(startSession.mock.calls.at(-1)?.[0]).toMatchObject({
    session: file,
    modeId: "write",
    model: "local/current",
    thinkingOptionId: "high",
  });
  expect(session.describePersistence()).toEqual({
    ...persisted,
    metadata: { ...persisted.metadata, modeId: "write" },
  });
  const started = latch();
  replacement.prompt.mockImplementationOnce(async () => {
    started.release();
    return {};
  });
  const outcome = session.run(
    [
      { type: "text", text: "inspect" },
      { type: "image", data: "YQ==", mimeType: "image/png" },
      { type: "text", text: "report" },
    ],
    { clientMessageId: "new" },
  );
  await started.promise;
  expect(replacement.prompt.mock.calls).toEqual([
    [
      {
        message: "inspect\n\nreport",
        images: [{ type: "image", data: "YQ==", mimeType: "image/png" }],
      },
    ],
  ]);
  active.emit({ type: "process_exit", error: "old process" });
  replacement.emit({ type: "turn_start" });
  replacement.acceptPrompt("inspect\n\nreport", "native-new");
  replacement.streamAssistantText("Ready", "active-answer");
  replacement.finishTurn();
  await expect(outcome).resolves.toEqual({
    sessionId: persisted.sessionId,
    finalText: "Ready",
    timeline: [
      {
        type: "user_message",
        text: "inspect\n\nreport",
        messageId: "native-new",
        clientMessageId: "new",
      },
      { type: "assistant_message", messageId: "active-answer", text: "Ready" },
    ],
  });
  expect(events.filter((event) => event.type === "turn_failed")).toEqual([]);
  await session.close();
  expect(
    [failedProbe, probe, active, candidate, replacement].map(
      (port) => port.close.mock.calls.length,
    ),
  ).toEqual([1, 1, 1, 1, 1]);
  expect(replacement.listeners.size).toBe(0);
});

test("steer conflicts do not consume the next client id; provider cancellation and an accepted steer settle only the intended approvals", async () => {
  const { session, events, sdk } = await interactive();
  const { turnId } = await session.startTurn("review", { clientMessageId: "client-first" });
  sdk.emit({ type: "turn_start" });
  sdk.acceptPrompt("review", "entry-first");
  sdk.emit({
    type: "extension_ui_request",
    id: "a",
    method: "select",
    title: "Allow tool: edit\nFile: project.md",
    options: ["Approve", "Deny"],
  });
  sdk.emit({
    type: "extension_ui_request",
    id: "b",
    method: "select",
    title: "Allow tool: write\nPath: report.md\nContent:\nrevised",
    options: ["Approve", "Deny"],
  });
  const steer = {
    expectedTurnId: turnId,
    clearPendingPermissions: true,
    clientMessageId: "discarded",
  };
  await expect(session.startTurn("overlap")).rejects.toThrow("An OMP turn is already active");
  await expect(session.revertConversation({ messageId: "entry-first" })).rejects.toMatchObject({
    name: "RewindNotAppliedError",
    message: "Cannot rewind the OMP conversation while a turn is active",
  });
  await expect(
    session.steerActiveTurn("wrong turn", { ...steer, expectedTurnId: "stale" }),
  ).resolves.toEqual({ status: "unavailable" });
  await expect(session.steerActiveTurn("/compact now", steer)).resolves.toEqual({
    status: "unavailable",
  });
  expect(sdk.steer.mock.calls).toEqual([]);
  const steerError = new Error("OMP RPC process is closed");
  sdk.steer.mockRejectedValueOnce(steerError);
  await expect(session.steerActiveTurn("first correction", steer)).rejects.toBe(steerError);
  expect(session.getPendingPermissions()).toMatchObject([
    { id: "a", kind: "tool", detail: { type: "edit", filePath: "project.md" } },
    { id: "b", kind: "tool", detail: { type: "write", filePath: "report.md", content: "revised" } },
  ]);
  sdk.emit({ type: "extension_ui_request", method: "cancel", id: "expired", targetId: "a" });
  sdk.emit({ type: "extension_ui_request", method: "cancel", id: "repeated", targetId: "a" });
  await expect(session.respondToPermission("a", { behavior: "allow" })).rejects.toThrow(
    "No pending permission request with id 'a'",
  );
  expect(sdk.respondToExtensionUiRequest.mock.calls).toEqual([]);
  await expect(
    session.steerActiveTurn("second correction", { ...steer, clientMessageId: "client-correct" }),
  ).resolves.toEqual({ status: "accepted" });
  expect(session.getPendingPermissions()).toEqual([]);
  expect(sdk.respondToExtensionUiRequest.mock.calls).toEqual([["b", { value: "Deny" }]]);
  expect(events.filter((event) => event.type === "permission_resolved")).toEqual([
    {
      type: "permission_resolved",
      provider,
      turnId,
      requestId: "a",
      resolution: { behavior: "deny", message: "OMP closed the question." },
    },
    {
      type: "permission_resolved",
      provider,
      turnId,
      requestId: "b",
      resolution: { behavior: "deny", message: "The user sent a message instead of approving." },
    },
  ]);
  sdk.getBranchMessages.mockResolvedValueOnce([
    { entryId: "old", text: "expanded correction" },
    { entryId: "latest", text: "expanded correction" },
  ]);
  sdk.emit({ type: "message_end", message: { role: "user", content: "expanded correction" } });
  await nextTask();
  sdk.acceptPrompt("expanded correction", "latest");
  expect(events.filter((event) => event.type === "timeline")).toEqual([
    {
      type: "timeline",
      provider,
      turnId,
      item: {
        type: "user_message",
        text: "review",
        messageId: "entry-first",
        clientMessageId: "client-first",
      },
    },
    {
      type: "timeline",
      provider,
      turnId,
      item: {
        type: "user_message",
        text: "expanded correction",
        messageId: "latest",
        clientMessageId: "client-correct",
      },
    },
  ]);
  await expect(session.canStopRuntime()).resolves.toBe(false);
  await session.interrupt();
  expect(events.at(-1)).toEqual({ type: "turn_canceled", provider, turnId, reason: "interrupted" });
  await expect(session.canStopRuntime()).resolves.toBe(true);
  await expect(session.revertConversation({ messageId: "  " })).rejects.toMatchObject({
    name: "RewindNotAppliedError",
    message: "OMP rewind requires a user message id",
  });
  expect(sdk.branch.mock.calls).toEqual([]);
  sdk.getState.mockRejectedValueOnce(new Error("state temporarily unavailable"));
  await expect(session.revertConversation({ messageId: "  latest " })).resolves.toEqual({
    kind: "at_target",
  });
  expect(sdk.branch.mock.calls).toEqual([["latest"]]);
  expect(sdk.getState).toHaveBeenCalledTimes(3);
});

test("a timed-out stop cancels the running tool once, and the next turn survives late rejection from the retired runtime", async () => {
  const { session, events, sdk: first, startSession } = await interactive();
  const persistence = session.describePersistence();
  const submitted = latch();
  const late = latch();
  first.prompt.mockImplementationOnce(async () => {
    submitted.release();
    await late.promise;
    throw new Error("late prompt rejection");
  });
  const { turnId } = await session.startTurn("find files", { clientMessageId: "one" });
  await submitted.promise;
  first.emit({ type: "turn_start" });
  first.acceptPrompt("find files", "native-one");
  first.emit({
    type: "tool_execution_start",
    toolCallId: "search",
    toolName: "glob",
    args: { pattern: "*.md" },
    intent: "Locate notes",
  });
  first.emit({
    type: "tool_execution_update",
    toolCallId: "search",
    toolName: "glob",
    partialResult: "one.md",
  });
  first.abort.mockImplementationOnce(async () => {
    first.emit({ type: "process_exit", stopTimedOut: true, error: "retired after abort" });
  });
  await session.interrupt();
  const tool = {
    type: "tool_call",
    callId: "search",
    name: "glob",
    error: null,
    metadata: { intent: "Locate notes" },
  };
  const detail = { type: "search", toolName: "glob", query: "*.md" };
  expect(events.slice(-4)).toEqual([
    { type: "timeline", provider, turnId, item: { ...tool, status: "running", detail } },
    {
      type: "timeline",
      provider,
      turnId,
      item: { ...tool, status: "running", detail: { ...detail, content: "one.md" } },
    },
    { type: "timeline", provider, turnId, item: { ...tool, status: "canceled", detail } },
    { type: "turn_canceled", provider, turnId, reason: "interrupted" },
  ]);
  const ready = latch();
  const next = new RuntimePort(first.state);
  startSession.mockResolvedValueOnce(next);
  next.prompt.mockImplementationOnce(async () => {
    ready.release();
    return {};
  });
  const retry = session.run("try again", { clientMessageId: "two" });
  await ready.promise;
  expect(first.close).toHaveBeenCalledTimes(1);
  expect(first.listeners.size).toBe(0);
  expect(startSession.mock.calls[1]?.[0].session).toBe(first.state.sessionFile);
  expect(next.prompt.mock.calls).toEqual([[{ message: "try again" }]]);
  expect(session.describePersistence()).toEqual(persistence);
  next.emit({ type: "turn_start" });
  next.acceptPrompt("try again", "native-two");
  late.release();
  await nextTask();
  first.streamAssistantText("ignored", "old");
  next.streamAssistantText("Found", "new");
  next.finishTurn();
  await expect(retry).resolves.toEqual({
    sessionId: first.state.sessionId,
    finalText: "Found",
    timeline: [
      { type: "user_message", messageId: "native-two", clientMessageId: "two", text: "try again" },
      { type: "assistant_message", messageId: "new", text: "Found" },
    ],
  });
  expect(events.filter((e) => e.type.startsWith("turn_")).map((e) => e.type)).toEqual([
    "turn_started",
    "turn_canceled",
    "turn_started",
    "turn_completed",
  ]);
  await expect(session.canStopRuntime()).resolves.toBe(true);
  await session.close();
  expect(next.close).toHaveBeenCalledTimes(1);
  expect(next.listeners.size).toBe(0);
  expect(session.usageSession()).toBeNull();
});

test("a command result received before its prompt acknowledgment flushes only its own output on failure and releases the next prompt", async () => {
  const settling = latch();
  const resume = latch();
  const { session, events, sdk } = await interactive({
    waitForSettle: async () => {
      settling.release();
      await resume.promise;
    },
  });
  sdk.prompt.mockResolvedValueOnce({ requestId: "command-1", agentInvoked: true });
  sdk.emit({
    type: "prompt_result",
    id: "command-1",
    agentInvoked: false,
    status: "error",
    error: { message: "unknown workspace" },
  });
  const { turnId } = await session.startTurn("/workspace old", { clientMessageId: "selection" });
  await settling.promise;
  sdk.emit({ type: "command_output", text: "  \u001b[31mMissing: old\u001b[0m " });
  sdk.emit({ type: "command_output", text: "   " });
  sdk.emit({ type: "prompt_result", id: "unrelated", agentInvoked: true });
  expect(events).toEqual([]);
  const ended = latch();
  session.subscribe((event) => {
    if (event.type === "turn_failed") ended.release();
  });
  resume.release();
  await ended.promise;
  expect(events).toEqual([
    {
      type: "timeline",
      provider,
      turnId,
      item: { type: "user_message", text: "/workspace old", clientMessageId: "selection" },
    },
    {
      type: "timeline",
      provider,
      turnId,
      item: { type: "assistant_message", text: "Missing: old" },
    },
    { type: "turn_failed", provider, turnId, error: "unknown workspace" },
  ]);
  await expect(session.canStopRuntime()).resolves.toBe(true);
  const submitted = latch();
  sdk.prompt.mockImplementationOnce(async () => {
    submitted.release();
    return { requestId: "command-2", agentInvoked: true };
  });
  const next = session.run("continue", { clientMessageId: "continue" });
  await submitted.promise;
  sdk.emit({ type: "turn_start" });
  sdk.acceptPrompt("continue", "native");
  sdk.emit({ type: "command_output", text: "\u001b[32mReady\u001b[0m" });
  sdk.finishTurn();
  await expect(next).resolves.toEqual({
    sessionId: sdk.state.sessionId,
    finalText: "Ready",
    timeline: [
      { type: "user_message", text: "continue", clientMessageId: "continue", messageId: "native" },
      { type: "assistant_message", text: "Ready" },
    ],
  });
});

test("a background stop confirmation can time out and be retried; interrupt wins over a pending idle check", async () => {
  const { session, events, sdk } = await interactive();
  const { turnId } = await session.startTurn("index files");
  sdk.emit({ type: "turn_start" });
  sdk.acceptPrompt("index files", "index-user");
  const status = {
    type: "extension_ui_request",
    method: "setStatus",
    statusKey: "paseo:background-work",
  } satisfies Pick<
    Extract<OmpRuntimeEvent, { type: "extension_ui_request" }>,
    "type" | "method" | "statusKey"
  >;
  sdk.emit({
    ...status,
    id: "jobs",
    statusText: JSON.stringify({ v: 1, jobs: [{ id: "bg_1", type: "bash", label: "index" }] }),
  });
  sdk.emit({
    type: "agent_end",
    isTerminal: false,
    awaitingAsyncWork: true,
    messages: [{ role: "assistant", content: [] }],
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  sdk.prompt.mockResolvedValueOnce({ requestId: "kill-1" });
  const stopped = session.stopBackgroundWork("bg_1");
  sdk.emit({ type: "command_output", text: "Cancelled background job bg_1." });
  const timeout = expect(stopped).rejects.toThrow("Background work confirmation timed out");
  await nextTask();
  sdk.emit({ type: "prompt_result", id: "kill-1", agentInvoked: false });
  await vi.advanceTimersByTimeAsync(15000);
  await timeout;
  vi.useRealTimers();
  expect(events.filter((e) => e.type === "background_work")).toEqual([
    {
      type: "background_work",
      provider,
      items: [{ id: "bg_1", kind: "shell", description: "index", command: "index", canStop: true }],
    },
  ]);
  const unlock = latch();
  const waiting = latch();
  sdk.getState.mockImplementationOnce(async () => {
    waiting.release();
    await unlock.promise;
    return sdk.state;
  });
  sdk.prompt.mockResolvedValueOnce({ requestId: "kill-2" });
  const retry = session.stopBackgroundWork("bg_1");
  await nextTask();
  sdk.emit({ type: "prompt_result", id: "kill-2", agentInvoked: false });
  sdk.emit({ ...status, id: "empty", statusText: JSON.stringify({ v: 1, jobs: [] }) });
  await waiting.promise;
  try {
    await session.interrupt();
  } finally {
    unlock.release();
  }
  await retry;
  expect(sdk.prompt.mock.calls).toEqual([
    [{ message: "index files" }],
    [{ message: "/jobs kill bg_1" }],
    [{ message: "/jobs kill bg_1" }],
  ]);
  expect(events.filter((e) => e.type === "timeline")).toEqual([
    {
      type: "timeline",
      provider,
      turnId,
      item: { type: "user_message", messageId: "index-user", text: "index files" },
    },
  ]);
  expect(events.slice(-2)).toEqual([
    { type: "background_work", provider, items: [] },
    { type: "turn_canceled", provider, turnId, reason: "interrupted" },
  ]);
  expect(events.filter((e) => e.type === "turn_completed" || e.type === "turn_failed")).toEqual([]);
  await expect(session.canStopRuntime()).resolves.toBe(true);
});

test("manual command conflicts leave a single progress pair, and failed settings and handoff commands can be retried", async () => {
  const { session, events, sdk } = await interactive();
  const output: AgentStreamEvent[] = [];
  expect(session.tryHandleOutOfBand("/follow-up   ")).toBeNull();
  expect(session.tryHandleOutOfBand("/path/to/file")).toBeNull();
  expect(session.tryHandleOutOfBand([{ type: "text", text: "/compact" }])).toBeNull();
  const release = latch();
  sdk.compact.mockReturnValueOnce(release.promise);
  const running = command(session, "/compact preserve context", output);
  sdk.emit({ type: "compaction_start", reason: "manual" });
  await expect(command(session, "/compact duplicate", output)).rejects.toThrow(
    "An OMP compact command is already running",
  );
  sdk.emit({ type: "compaction_end", reason: "manual" });
  release.release();
  await running;
  expect(sdk.compact.mock.calls).toEqual([["preserve context"]]);
  expect(output).toEqual(
    ["loading", "completed"].map((status) => ({
      type: "timeline",
      provider,
      item: { type: "compaction", trigger: "manual", status },
    })),
  );
  expect(events).toEqual([]);
  output.length = 0;
  await command(session, "/autocompact later", output);
  delete sdk.state.autoCompactionEnabled;
  await command(session, "/autocompact", output);
  sdk.setAutoCompaction.mockRejectedValueOnce(new Error("settings locked"));
  await command(session, "/autocompact on", output);
  await command(session, "/autocompact off", output);
  await command(session, "/autocompact toggle", output);
  sdk.handoff.mockRejectedValueOnce(new Error("not ready"));
  await command(session, "/handoff start", output);
  await command(session, "/handoff  use notes  ", output);
  expect(sdk.setAutoCompaction.mock.calls).toEqual([[true], [false], [true]]);
  expect(sdk.state.autoCompactionEnabled).toBe(true);
  expect(sdk.handoff.mock.calls).toEqual([["start"], ["use notes"]]);
  expect(output).toEqual(
    [
      "[Error] Usage: /autocompact [on|off|toggle]",
      "[Error] Auto-compaction state is unavailable. Use /autocompact on or /autocompact off.",
      "[Error] Failed to set auto-compaction: settings locked",
      "Auto-compaction disabled.",
      "Auto-compaction enabled.",
      "[Error] Failed to hand off turn: not ready",
    ].map((text) => ({ type: "timeline", provider, item: { type: "assistant_message", text } })),
  );
  expect(sdk.prompt.mock.calls).toEqual([]);
});
