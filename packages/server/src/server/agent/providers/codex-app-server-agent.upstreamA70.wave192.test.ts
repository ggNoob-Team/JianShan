import { expect, onTestFinished, test } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { createTempDirSync } from "../../../test-utils/temp-dir.js";
import { AgentTurnStartCanceledError, type AgentStreamEvent } from "../agent-sdk-types.js";
import { CodexAppServerAgentSession } from "./codex-app-server-agent.js";
import {
  createFakeCodexAppServer,
  waitForNextEvent,
  waitForNextPermission,
  waitForTimelineToolCall,
  type FakeCodexAppServer,
} from "./codex/test-utils/fake-app-server.js";

const threadId = "thread-1";
const native = "fake-turn-1";
const cwd = "/synthetic/notes";

function fixture(
  server: FakeCodexAppServer,
  options: { metadata?: Record<string, unknown>; replacement?: FakeCodexAppServer } = {},
) {
  const peers = options.replacement ? [server, options.replacement] : [server];
  const home = createTempDirSync("codex-offline-wave192-");
  let opened = 0;
  const session = new CodexAppServerAgentSession(
    { provider: "codex", cwd, model: "gpt-5.4", modeId: "auto" },
    options.metadata ? { sessionId: threadId, metadata: options.metadata } : null,
    createTestLogger(),
    async () => {
      const peer = peers[opened++];
      if (!peer) throw new Error("No additional in-memory App Server was provisioned");
      return peer.child;
    },
    { codexHome: home, environment: { CODEX_HOME: home } },
  );
  const events: AgentStreamEvent[] = [];
  const release = session.subscribe((event) => {
    events.push(event);
  });
  onTestFinished(async () => {
    release();
    await session.close();
    for (const peer of peers) peer.assertNoErrors();
  });
  return { session, events };
}

function requests(server: FakeCodexAppServer, method: string) {
  return server
    .requests()
    .filter((row) => row.method === method)
    .map((row) => row.params);
}
function notify(server: FakeCodexAppServer, method: string, params: object) {
  server.child.stdout.write(`${JSON.stringify({ method, params })}\n`);
}
function gate() {
  let open: () => void = () => {
    throw new Error("Uninitialized gate");
  };
  const done = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { done, open };
}
async function begin(
  session: CodexAppServerAgentSession,
  server: FakeCodexAppServer,
  prompt: string,
  turnId = native,
  clientMessageId?: string,
) {
  const accepted = await session.startTurn(prompt, { clientMessageId });
  const started = waitForNextEvent(session, "turn_started");
  server.startsTurn({ threadId, turnId });
  await expect(started).resolves.toMatchObject({ provider: "codex", turnId: accepted.turnId });
  return accepted.turnId;
}
async function finish(
  session: CodexAppServerAgentSession,
  server: FakeCodexAppServer,
  turnId: string,
) {
  const finished = waitForNextEvent(session, "turn_completed");
  server.completeTurn({ threadId });
  await expect(finished).resolves.toMatchObject({ provider: "codex", turnId });
}
function timeline(events: AgentStreamEvent[]) {
  return events.flatMap((e) => (e.type === "timeline" ? [{ turnId: e.turnId, item: e.item }] : []));
}
function question(id: string) {
  return {
    type: "agentMessage",
    id,
    delivery: "async",
    questions: [{ title: "Destination?", options: ["Notes", "Archive"] }, { title: "Reason?" }],
  };
}

test("cancel during a held resume consumes neither the prompt nor its client identity and retry reuses the loaded thread", async () => {
  const resume = gate();
  let loaded = false;
  const server = createFakeCodexAppServer({
    "thread/loaded/list": () => ({ data: loaded ? [threadId] : [] }),
    "thread/resume": async () => {
      await resume.done;
      loaded = true;
      return { thread: { id: threadId } };
    },
  });
  const { session, events } = fixture(server, { metadata: {} });
  const canceled = expect(
    session.startTurn("withdrawn", { clientMessageId: "old-id" }),
  ).rejects.toBeInstanceOf(AgentTurnStartCanceledError);
  await server.waitForRequest("thread/resume");
  const stop = session.interrupt();
  await expect(session.startTurn("concurrent")).rejects.toThrow(
    "A foreground turn is already active",
  );
  resume.open();
  await Promise.all([canceled, stop]);
  expect(requests(server, "turn/start")).toEqual([]);
  expect(requests(server, "turn/interrupt")).toEqual([]);
  const turnId = await begin(session, server, "replacement", native, "new-id");
  server.acceptsUserMessage({ threadId, turnId: native, itemId: "new-item", text: "replacement" });
  await finish(session, server, turnId);
  expect(requests(server, "thread/resume")).toEqual([{ threadId, cwd, excludeTurns: true }]);
  expect(requests(server, "thread/start")).toEqual([]);
  expect(requests(server, "turn/start")).toMatchObject([
    { threadId, input: [{ type: "text", text: "replacement" }] },
  ]);
  expect(timeline(events)).toEqual([
    {
      turnId,
      item: {
        type: "user_message",
        messageId: "new-item",
        clientMessageId: "new-id",
        text: "replacement",
      },
    },
  ]);
});

test("history restores answered and dismissed cards, not the provider's stale options; only an outstanding answer keeps the runtime alive", async () => {
  const answered = question("answered");
  const dismissed = question("dismissed");
  const pending = question("pending");
  const records = [
    { item: answered, resolution: ["Archive", "Already read"] },
    { item: dismissed, resolution: "dismissed" },
    { item: pending },
  ];
  const server = createFakeCodexAppServer({
    "thread/read": () => ({
      thread: { id: threadId, turns: [{ id: "old-turn", items: [answered, dismissed, pending] }] },
    }),
  });
  const { session } = fixture(server, { metadata: { asyncQuestions: records } });
  await session.connect();
  const cards = [];
  for await (const event of session.streamHistory()) {
    if (event.type === "timeline" && event.item.type === "tool_call") cards.push(event.item);
  }
  const card = (callId: string, text: string) => ({
    type: "tool_call",
    callId,
    name: "request_user_input_async",
    status: "completed",
    error: null,
    detail: { type: "plain_text", icon: "brain", text },
  });
  expect(cards).toEqual([
    card("answered", "Destination?\nArchive\n\nReason?\nAlready read"),
    card("dismissed", "Destination?\nNotes, Archive\n\nReason?\n\nDismissed"),
    card("pending", "Destination?\nNotes, Archive\n\nReason?"),
  ]);
  expect(session.getPendingPermissions().map((r) => r.id)).toEqual(["permission-pending"]);
  await expect(session.canStopRuntime()).resolves.toBe(false);
  await expect(
    session.respondToPermission("permission-pending", {
      behavior: "allow",
      updatedInput: { answers: { "0": "Notes" } },
    }),
  ).rejects.toThrow("Answer Question 2 before submitting");
  expect(session.describePersistence()?.metadata.asyncQuestions).toEqual(records);
  await expect(
    session.respondToPermission("permission-pending", {
      behavior: "allow",
      updatedInput: { answers: { "0": " Notes ", "Question 2": "  New draft  " } },
    }),
  ).resolves.toEqual({
    followUpPrompt: "Answers to your questions:\n\nDestination?\nNotes\n\nReason?\nNew draft",
  });
  expect(session.describePersistence()?.metadata.asyncQuestions).toEqual([
    records[0],
    records[1],
    { item: pending, resolution: ["Notes", "New draft"] },
  ]);
  expect(session.getPendingPermissions()).toEqual([]);
  await expect(session.canStopRuntime()).resolves.toBe(true);
  expect(requests(server, "turn/start")).toEqual([]);
  expect(requests(server, "turn/steer")).toEqual([]);
});

test("an unavailable steer and a mismatched acknowledgement leave the same asynchronous question answerable until the native turn accepts it", async () => {
  let attempt = 0;
  const server = createFakeCodexAppServer({
    "turn/steer": () => {
      attempt++;
      if (attempt === 1)
        return { __jsonRpcError: { code: -32600, message: "no active turn to steer" } };
      if (attempt === 2) return { turnId: "unrelated-turn" };
      return { turn: { id: native } };
    },
  });
  const { session, events } = fixture(server);
  const turnId = await begin(session, server, "Ask before filing");
  const item = question("decision");
  const shown = waitForTimelineToolCall(session, item.id);
  notify(server, "item/completed", { threadId, turnId: native, item });
  await shown;
  const requestId = "permission-decision";
  const answer = () =>
    session.respondToPermission(requestId, {
      behavior: "allow",
      updatedInput: { answers: { "0": "Notes", "1": "New" } },
    });
  await expect(answer()).rejects.toThrow(
    "The active Codex turn changed. Retry sending your answer.",
  );
  await expect(answer()).rejects.toThrow("Codex returned an invalid steer acknowledgement");
  expect(session.getPendingPermissions().map((r) => r.id)).toEqual([requestId]);
  expect(events.filter((e) => e.type === "permission_resolved")).toEqual([]);
  expect(session.describePersistence()?.metadata.asyncQuestions).toEqual([{ item }]);
  await answer();
  notify(server, "item/completed", { threadId, turnId: native, item });
  await finish(session, server, turnId);
  const submission = {
    threadId,
    expectedTurnId: native,
    input: [
      { type: "text", text: "Answers to your questions:\n\nDestination?\nNotes\n\nReason?\nNew" },
    ],
  };
  expect(requests(server, "turn/steer")).toMatchObject([submission, submission, submission]);
  expect(events.filter((e) => e.type === "permission_requested").map((e) => e.request.id)).toEqual([
    requestId,
  ]);
  expect(events.filter((e) => e.type === "permission_resolved").map((e) => e.requestId)).toEqual([
    requestId,
  ]);
  expect(session.getPendingPermissions()).toEqual([]);
  expect(session.describePersistence()?.metadata.asyncQuestions).toEqual([
    { item, resolution: ["Notes", "New"] },
  ]);
  expect(timeline(events)).toMatchObject([
    {
      turnId,
      item: { callId: item.id, detail: { text: "Destination?\nNotes, Archive\n\nReason?" } },
    },
    { turnId, item: { callId: item.id, detail: { text: "Destination?\nNotes\n\nReason?\nNew" } } },
  ]);
});

test("tagged, reordered and whitespace-normalized echoes consume only their own submissions, ignoring replay of persisted messages", async () => {
  const history = {
    type: "userMessage",
    id: "prior",
    content: [{ type: "text", text: "prior prompt" }],
  };
  const server = createFakeCodexAppServer({
    "thread/read": () => ({ thread: { turns: [{ id: "old", items: [history] }] } }),
    "turn/steer": () => ({ turnId: native }),
  });
  const { session, events } = fixture(server, { metadata: {} });
  const turnId = await begin(session, server, "open", native, "main");
  notify(server, "item/completed", { threadId, turnId: "old", item: history });
  await expect(
    session.steerActiveTurn("note A", { expectedTurnId: turnId, clientMessageId: "a" }),
  ).resolves.toEqual({ status: "accepted" });
  await expect(
    session.steerActiveTurn("note B", { expectedTurnId: turnId, clientMessageId: "b" }),
  ).resolves.toEqual({ status: "accepted" });
  const tagged = {
    type: "userMessage",
    id: "second",
    clientUserMessageId: "b",
    content: [{ type: "text", text: "expanded B" }],
  };
  notify(server, "item/started", { threadId, turnId: native, item: tagged });
  notify(server, "item/completed", { threadId, turnId: native, item: tagged });
  server.acceptsUserMessage({ threadId, turnId: native, itemId: "first", text: "expanded main" });
  server.acceptsUserMessage({ threadId, turnId: native, itemId: "third", text: "  note A  " });
  server.acceptsUserMessage({ threadId, turnId: native, itemId: "external", text: "note B" });
  await finish(session, server, turnId);
  expect(timeline(events)).toEqual([
    {
      turnId,
      item: { type: "user_message", messageId: "second", clientMessageId: "b", text: "expanded B" },
    },
    {
      turnId,
      item: {
        type: "user_message",
        messageId: "first",
        clientMessageId: "main",
        text: "expanded main",
      },
    },
    {
      turnId,
      item: { type: "user_message", messageId: "third", clientMessageId: "a", text: "  note A  " },
    },
    { turnId, item: { type: "user_message", messageId: "external", text: "note B" } },
  ]);
});

test("a duplicated completion cannot replace an already streamed answer, but the next turn may reuse the same native item ID", async () => {
  const server = createFakeCodexAppServer();
  const { session, events } = fixture(server);
  const first = await begin(session, server, "render a list");
  const itemId = "reply";
  server.says({ threadId, itemId, chunks: ["  ", "- ", "first"], text: "  - first!" });
  notify(server, "item/completed", {
    threadId,
    turnId: native,
    item: { type: "agentMessage", id: itemId, text: "stale duplicate" },
  });
  await finish(session, server, first);
  const second = await begin(session, server, "corrected text", "fake-turn-2");
  server.says({ threadId, itemId, chunks: ["draft"], text: "replacement" });
  notify(server, "item/completed", {
    threadId,
    turnId: "fake-turn-2",
    item: { type: "agentMessage", id: itemId, text: "replacement" },
  });
  await finish(session, server, second);
  const row = (turnId: string, text: string) => ({
    turnId,
    item: { type: "assistant_message", messageId: itemId, text },
  });
  expect(timeline(events)).toEqual([
    row(first, "  - "),
    row(first, "first"),
    row(first, "!"),
    row(second, "draft"),
    row(second, "replacement"),
  ]);
  expect(events.filter((e) => e.type === "turn_completed").map((e) => e.turnId)).toEqual([
    first,
    second,
  ]);
});

test("a turn/start RPC failure clears the foreground lane and a later turn recovers on the same in-memory app server", async () => {
  let starts = 0;
  const server = createFakeCodexAppServer({
    "turn/start": () => {
      starts += 1;
      return starts === 1
        ? { __jsonRpcError: { code: -32001, message: "synthetic turn admission failure" } }
        : { turn: { id: "recovered-native" } };
    },
  });
  const { session, events } = fixture(server);

  const failed = session.run("first attempt");
  await server.waitForTurnStart();
  await expect(failed).rejects.toThrow("synthetic turn admission failure");
  expect(session.getPendingPermissions()).toEqual([]);
  expect(events.filter((event) => event.type === "turn_failed")).toEqual([]);

  const recovered = session.run("retry after admission failure");
  await server.waitForTurnStart(2);
  const started = waitForNextEvent(session, "turn_started");
  server.startsTurn({ threadId, turnId: "recovered-native" });
  const event = await started;
  if (!event.turnId) throw new Error("Recovered turn has no public ID");
  expect(event.provider).toBe("codex");
  server.says({ threadId, itemId: "recovered-answer", text: "Recovered after retry." });
  await finish(session, server, event.turnId);
  await expect(recovered).resolves.toMatchObject({
    sessionId: threadId,
    finalText: "Recovered after retry.",
  });
  expect(requests(server, "turn/start")).toMatchObject([
    { threadId, input: [{ type: "text", text: "first attempt" }] },
    { threadId, input: [{ type: "text", text: "retry after admission failure" }] },
  ]);
  expect(timeline(events)).toEqual([
    {
      turnId: event.turnId,
      item: {
        type: "assistant_message",
        messageId: "recovered-answer",
        text: "Recovered after retry.",
      },
    },
  ]);
  expect(session.getPendingPermissions()).toEqual([]);
});

test("unsupported elicitation modes decline on the wire without disturbing a concurrent command approval", async () => {
  const server = createFakeCodexAppServer();
  const { session, events } = fixture(server);
  const turnId = await begin(session, server, "review notes");
  const asked = waitForNextPermission(session);
  server.requestCommandApproval({
    threadId,
    turnId: native,
    itemId: "command",
    approvalId: "review",
    command: "synthetic-review",
    cwd,
    reason: "Review notes",
  });
  const { request } = await asked;
  expect(request).toMatchObject({
    id: "permission-review",
    name: "CodexBash",
    metadata: { threadId, turnId: native, itemId: "command" },
  });
  const urlResponse = server.nextResponse();
  server.child.stdout.write(
    `${JSON.stringify({ jsonrpc: "2.0", id: 901, method: "mcpServer/elicitation/request", params: { threadId, turnId: native, serverName: "library", mode: "url", message: "Open external form?", url: "https://example.invalid/form" } })}\n`,
  );
  const declined = { action: "decline", content: null, _meta: null };
  expect(JSON.parse(await urlResponse)).toEqual({ id: 901, result: declined });
  server.requestMcpElicitation({
    threadId,
    turnId: native,
    serverName: "library",
    message: "Fill in a category",
    requestedSchema: {
      type: "object",
      required: ["category"],
      properties: { category: { type: "string" } },
    },
  });
  await expect(server.waitForMcpElicitationDecision()).resolves.toEqual(declined);
  expect(session.getPendingPermissions()).toEqual([request]);
  await session.respondToPermission(request.id, { behavior: "allow" });
  await expect(server.waitForCommandApprovalDecision("review")).resolves.toEqual({
    decision: "accept",
  });
  await finish(session, server, turnId);
  expect(events.filter((e) => e.type === "permission_requested").map((e) => e.request.id)).toEqual([
    request.id,
  ]);
  expect(
    events.filter((e) => e.type === "permission_resolved").map((e) => [e.requestId, e.resolution]),
  ).toEqual([[request.id, { behavior: "allow" }]]);
  expect(session.getPendingPermissions()).toEqual([]);
});

test("remote withdrawal settles exactly its own MCP form; a stale persistence choice cannot grant broader access to the other form", async () => {
  const server = createFakeCodexAppServer();
  const { session, events } = fixture(server);
  const turnId = await begin(session, server, "check permissions");
  const form = {
    threadId,
    turnId: native,
    serverName: "library",
    message: "Read the draft?",
    requestedSchema: { type: "object", properties: {} },
    _meta: { codex_approval_kind: "mcp_tool_call", tool_name: "read", persist: ["session"] },
  };
  const first = waitForNextPermission(session);
  // The fake's convenience waiter follows the most recent form. Give the
  // first request an independent wire ID to verify out-of-order replies.
  server.child.stdout.write(
    `${JSON.stringify({ jsonrpc: "2.0", id: 902, method: "mcpServer/elicitation/request", params: { ...form, mode: "form" } })}\n`,
  );
  const keep = (await first).request;
  const second = waitForNextPermission(session);
  server.requestMcpElicitation({ ...form, message: "Read the archive?" });
  const withdraw = (await second).request;
  expect(keep.id).not.toBe(withdraw.id);
  expect(session.getPendingPermissions()).toEqual([keep, withdraw]);
  expect(keep).toMatchObject({ name: "library.read", mcp: { server: "library", tool: "read" } });
  const withdrawn = waitForNextEvent(session, "permission_resolved");
  server.resolvesMcpElicitation();
  server.resolvesMcpElicitation();
  await expect(withdrawn).resolves.toMatchObject({
    requestId: withdraw.id,
    resolution: { behavior: "deny", interrupt: true },
  });
  await expect(server.waitForMcpElicitationDecision()).resolves.toEqual({
    action: "cancel",
    content: null,
    _meta: null,
  });
  expect(session.getPendingPermissions()).toEqual([keep]);
  await expect(session.respondToPermission(withdraw.id, { behavior: "allow" })).rejects.toThrow(
    `No pending Codex app-server permission request with id '${withdraw.id}'`,
  );
  const answer = { behavior: "allow", selectedActionId: "mcp_persist_always" } satisfies Parameters<
    typeof session.respondToPermission
  >[1];
  const firstReply = server.nextResponse();
  await session.respondToPermission(keep.id, answer);
  expect(JSON.parse(await firstReply)).toEqual({
    id: 902,
    result: { action: "accept", content: {}, _meta: null },
  });
  await finish(session, server, turnId);
  expect(
    events.filter((e) => e.type === "permission_resolved").map((e) => [e.requestId, e.resolution]),
  ).toEqual([
    [withdraw.id, { behavior: "deny", interrupt: true }],
    [keep.id, answer],
  ]);
  expect(session.getPendingPermissions()).toEqual([]);
});

test("a force stop retires the old transport, dismisses only pending questions and resumes the saved thread on a fresh peer", async () => {
  const server = createFakeCodexAppServer();
  const replacement = createFakeCodexAppServer();
  const { session, events } = fixture(server, { replacement });
  const turnId = await begin(session, server, "ask and review");
  const item = question("unfinished");
  const shown = waitForTimelineToolCall(session, item.id);
  notify(server, "item/completed", { threadId, turnId: native, item });
  await shown;
  const asked = waitForNextPermission(session);
  server.requestCommandApproval({
    threadId,
    turnId: native,
    itemId: "held",
    command: "fixture-only",
    cwd,
    reason: "review",
  });
  const command = (await asked).request;
  expect(session.getPendingPermissions().map((r) => r.id)).toEqual([
    command.id,
    "permission-unfinished",
  ]);
  await Promise.all([session.forceInterrupt(), session.forceInterrupt()]);
  expect(server.child.stdin.writableEnded).toBe(true);
  expect(requests(server, "turn/interrupt")).toEqual([]);
  expect(session.getPendingPermissions()).toEqual([]);
  expect(session.describePersistence()).toMatchObject({
    sessionId: threadId,
    metadata: { asyncQuestions: [{ item, resolution: "dismissed" }] },
  });
  expect(
    events.filter(
      (e) =>
        e.type === "turn_canceled" || e.type === "turn_failed" || e.type === "permission_resolved",
    ),
  ).toMatchObject([
    {
      type: "permission_resolved",
      requestId: "permission-unfinished",
      resolution: { behavior: "deny", message: "Interrupted" },
    },
    { type: "turn_canceled", turnId, reason: "interrupted" },
  ]);
  const next = await begin(session, replacement, "after restart");
  expect(next).not.toBe(turnId);
  await expect(session.respondToPermission(command.id, { behavior: "allow" })).rejects.toThrow(
    `No pending Codex app-server permission request with id '${command.id}'`,
  );
  replacement.says({ threadId, itemId: "fresh", text: "Back online" });
  await finish(session, replacement, next);
  expect(requests(replacement, "thread/start")).toEqual([]);
  expect(requests(replacement, "turn/start")).toMatchObject([
    { threadId, input: [{ text: "after restart" }] },
  ]);
  expect(timeline(events).at(-1)).toEqual({
    turnId: next,
    item: { type: "assistant_message", messageId: "fresh", text: "Back online" },
  });
  expect(events.filter((e) => e.type === "turn_failed")).toEqual([]);
});

test("canceling a queued start during prior command cleanup sends no extra interrupt and leaves a clean retry lane", async () => {
  const cleanup = gate();
  const terminate = "thread/backgroundTerminals/terminate";
  const server = createFakeCodexAppServer({
    [terminate]: async () => {
      await cleanup.done;
      return { terminated: true };
    },
  });
  const { session, events } = fixture(server);
  const first = await begin(session, server, "preview");
  const command = {
    threadId,
    turnId: native,
    itemId: "preview",
    processId: "synthetic-pty",
    command: "fixture-preview",
  };
  const shown = waitForTimelineToolCall(session, command.itemId);
  server.startsTerminalCommand(command);
  server.startsTerminalCommand(command);
  await shown;
  const stop = session.interrupt();
  await expect(server.waitForRequest("turn/interrupt")).resolves.toEqual({
    threadId,
    turnId: native,
  });
  server.completeTurn({ threadId, status: "interrupted" });
  await stop;
  await expect(server.waitForRequest(terminate)).resolves.toEqual({
    threadId,
    processId: "synthetic-pty",
  });
  const canceled = expect(
    session.startTurn("withdraw before cleanup finishes"),
  ).rejects.toBeInstanceOf(AgentTurnStartCanceledError);
  await server.waitForRequest("thread/loaded/list");
  const stopAgain = session.interrupt();
  cleanup.open();
  await Promise.all([canceled, stopAgain]);
  expect(requests(server, "turn/interrupt")).toEqual([{ threadId, turnId: native }]);
  expect(requests(server, terminate)).toEqual([{ threadId, processId: "synthetic-pty" }]);
  expect(requests(server, "thread/backgroundTerminals/clean")).toEqual([]);
  const next = await begin(session, server, "fresh preview", "fake-turn-2");
  await finish(session, server, next);
  expect(requests(server, "turn/start")).toMatchObject([
    { input: [{ text: "preview" }] },
    { input: [{ text: "fresh preview" }] },
  ]);
  expect(timeline(events)).toMatchObject([
    {
      turnId: first,
      item: {
        type: "tool_call",
        callId: "preview",
        status: "running",
        detail: { type: "shell", command: "fixture-preview" },
      },
    },
  ]);
  expect(
    events
      .filter((e) => e.type === "turn_canceled" || e.type === "turn_completed")
      .map((e) => [e.type, e.turnId]),
  ).toEqual([
    ["turn_canceled", first],
    ["turn_completed", next],
  ]);
});
