import { setImmediate as nextTask } from "node:timers/promises";
import {
  createOpencodeClient,
  type AssistantMessage,
  type GlobalEvent,
  type Message,
  type Part,
  type PermissionRequest,
  type QuestionRequest,
  type Session,
  type TextPart,
  type ToolPart,
  type UserMessage,
} from "@opencode-ai/sdk/v2/client";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { z } from "zod";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import type { AgentSession, AgentSessionConfig, AgentStreamEvent } from "../agent-sdk-types.js";
import { OpenCodeAgentClient } from "./opencode-agent.js";
import type { OpenCodeEventSourceInput } from "./opencode/event-consumer.js";
import type {
  OpenCodeServerAcquisition,
  OpenCodeServerManagerLike,
} from "./opencode/server-manager.js";

const provider = "opencode";
const cwd = "/offline/review";
const root = "root-a70";
const childId = "child-a70";
const childDir = "/offline/checkout";
const time = Date.parse("2026-12-28T12:00:00.000Z");
const config: AgentSessionConfig = { provider, cwd, model: "local/base", modeId: "build" };
const handle = { provider, sessionId: root, nativeHandle: root, metadata: { ...config } };
const promptPath = `POST /session/${root}/prompt_async`;
const abortPath = `POST /session/${root}/abort`;
const sessionPath = `GET /session/${root}`;
const inventory = {
  connected: ["local"],
  all: [
    {
      id: "local",
      name: "Offline",
      source: "api",
      models: {
        base: { name: "Base", variants: { deep: {} } },
        "family/vision": { name: "Vision", variants: { deep: {} } },
        small: { name: "Small", variants: { quick: {} } },
      },
    },
  ],
};
function native(id = root, directory = cwd): Session {
  return {
    id,
    directory,
    projectID: "project",
    slug: "work",
    title: "   Saved review   ",
    version: "1",
    time: { created: time, updated: time + 1000 },
  };
}
function user(id: string, sessionID = root): UserMessage {
  return {
    id,
    sessionID,
    role: "user",
    time: { created: time },
    agent: "plan",
    model: { providerID: "local", modelID: "base" },
  };
}
function assistant(id: string, sessionID = root): AssistantMessage {
  return {
    id,
    sessionID,
    role: "assistant",
    parentID: "prompt",
    agent: "reviewer",
    mode: "build",
    providerID: "local",
    modelID: "base",
    path: { cwd, root: cwd },
    time: { created: time + 1000, completed: time + 2000 },
    cost: 0,
    tokens: { input: 12, output: 8, reasoning: 0, cache: { read: 0, write: 0 } },
  };
}
function text(messageID: string, value: string, sessionID = root): TextPart {
  return {
    id: `text-${messageID}`,
    type: "text",
    sessionID,
    messageID,
    text: value,
    time: { start: time + 1000, end: time + 2000 },
  };
}
function permission(id: string, sessionID = root): PermissionRequest {
  return {
    id,
    sessionID,
    permission: "bash",
    patterns: ["build *"],
    metadata: { command: "build docs", cwd: sessionID === root ? cwd : childDir },
    always: ["build *"],
  };
}
function question(id: string, sessionID = root): QuestionRequest {
  return {
    id,
    sessionID,
    questions: [
      {
        header: "Targets",
        question: "What should run?",
        multiple: true,
        options: [
          { label: "docs", description: "Pages" },
          { label: "tests", description: "Unit" },
        ],
      },
      { header: "Notes", question: "Any notes?", options: [] },
    ],
  };
}
function latch() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

interface Call {
  route: string;
  directory: string | null;
  body: unknown;
}
type Handler = (call: Call) => Response | Promise<Response>;
const ok = (value: unknown) => Response.json(value);
const error = (message: string, status = 503) => Response.json({ message }, { status });

// Use the actual SDK's parameter and response codecs. The fetch port only dispatches
// requests to in-memory handlers; there is no listener or network fallback.
class Server {
  readonly calls: Call[] = [];
  readonly unexpected: string[] = [];
  readonly listeners = new Set<(input: OpenCodeEventSourceInput) => void>();
  readonly ready = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  readonly routes: Record<string, Handler> = {
    "POST /session": () => ok(native()),
    "GET /provider": () => ok(inventory),
    "GET /session/status": () => ok({}),
    "GET /pty": () => ok([]),
    "GET /permission": () => ok([]),
    "GET /question": () => ok([]),
    [sessionPath]: () => ok(native()),
    [`${sessionPath}/children`]: () => ok([]),
    [`${sessionPath}/message`]: () => ok([]),
    [promptPath]: () => ok(true),
    [abortPath]: () => ok(true),
  };
  readonly release = vi.fn<OpenCodeServerAcquisition["release"]>().mockResolvedValue(undefined);
  readonly acquisition: OpenCodeServerAcquisition;
  constructor(readonly url = "http://first.invalid") {
    this.acquisition = {
      server: { url, port: 80 },
      environment: {},
      release: this.release,
      events: {
        ready: this.ready,
        subscribe: (listener) => {
          this.listeners.add(listener);
          return () => {
            this.listeners.delete(listener);
          };
        },
      },
    };
    onTestFinished(() => {
      expect(this.unexpected).toEqual([]);
    });
  }
  client(directory: string) {
    return createOpencodeClient({
      baseUrl: this.url,
      directory,
      fetch: async (input) => {
        if (!(input instanceof Request)) throw new Error("Expected SDK Request");
        const url = new URL(input.url);
        const route = `${input.method} ${url.pathname}`;
        const body: unknown = input.body ? await input.json() : null;
        const call = { route, body, directory: url.searchParams.get("directory") };
        this.calls.push(call);
        const handler = this.routes[route];
        if (!handler) {
          this.unexpected.push(route);
          return error(`Unexpected request ${route}`);
        }
        return handler(call);
      },
    });
  }
  sent(route: string) {
    return this.calls.filter((call) => call.route === route);
  }
  promptId(index = 0) {
    return z.object({ messageID: z.string().min(1) }).parse(this.sent(promptPath)[index]?.body)
      .messageID;
  }
  send(payload: GlobalEvent["payload"], directory = cwd) {
    for (const listener of this.listeners) listener({ directory, payload });
  }
  message(info: Message) {
    this.send({
      id: `msg-${info.id}`,
      type: "message.updated",
      properties: { sessionID: info.sessionID, info },
    });
  }
  part(part: Part) {
    this.send({
      id: `frame-${part.id}`,
      type: "message.part.updated",
      properties: { sessionID: part.sessionID, part, time },
    });
  }
  delta(messageID: string, delta: string, partID = `text-${messageID}`) {
    this.send({
      id: `delta-${partID}`,
      type: "message.part.delta",
      properties: { sessionID: root, messageID, partID, delta, field: "text" },
    });
  }
  idle(sessionID = root) {
    this.send({ id: `idle-${sessionID}`, type: "session.idle", properties: { sessionID } });
  }
  gap() {
    this.send({ id: "reconnect", type: "server.connected", properties: {} });
  }
  exit() {
    for (const listener of this.listeners)
      listener({ type: "server-exited", error: new Error("offline server exited") });
  }
}
function fixture() {
  const server = new Server();
  const next = new Server("http://second.invalid");
  const acquire = vi
    .fn<OpenCodeServerManagerLike["acquireCurrent"]>()
    .mockResolvedValue(server.acquisition);
  const dedicated = vi
    .fn<OpenCodeServerManagerLike["acquireDedicated"]>()
    .mockResolvedValue(server.acquisition);
  const existing = vi.fn<OpenCodeServerManagerLike["acquireExisting"]>().mockReturnValue(null);
  const manager: OpenCodeServerManagerLike = {
    acquireCurrent: acquire,
    acquireNew: acquire,
    acquireDedicated: dedicated,
    acquireExisting: existing,
    async shutdown() {},
  };
  const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
    serverManager: manager,
    resolveHomeDir: () => cwd,
    createClient: ({ baseUrl, directory }) => {
      const target = [server, next].find((item) => item.url === baseUrl);
      if (!target) throw new Error("Unregistered server");
      return target.client(directory);
    },
  });
  return { client, server, next, acquire, dedicated, existing };
}
function observe(session: AgentSession) {
  const events: AgentStreamEvent[] = [];
  const unsubscribe = session.subscribe((event) => {
    events.push(event);
  });
  let closing: Promise<void> | undefined;
  const close = () => (closing ??= session.close());
  onTestFinished(async () => {
    unsubscribe();
    await close();
  });
  return { events, close };
}
async function history(session: AgentSession) {
  const events: AgentStreamEvent[] = [];
  for await (const event of session.streamHistory()) events.push(event);
  return events;
}
async function stopAllowed(session: AgentSession) {
  if (!session.canStopRuntime) throw new Error("Expected runtime inspection");
  return session.canStopRuntime();
}
function timeline(events: AgentStreamEvent[]) {
  return events.flatMap((event) => (event.type === "timeline" ? [event.item] : []));
}
function children(events: AgentStreamEvent[]) {
  return events.flatMap((event) => (event.type === "provider_subagent" ? [event.event] : []));
}
afterEach(() => {
  vi.useRealTimers();
});

test("wrapped import uses only the retained branch for title, model, todo and structured reply; a part-level revert keeps its message", async () => {
  const { client, server, dedicated, acquire } = fixture();
  const current = native();
  current.revert = { messageID: "cut" };
  const todo: ToolPart = {
    type: "tool",
    tool: "todowrite",
    id: "tasks",
    callID: "todo-call",
    messageID: "answer",
    sessionID: root,
    state: {
      status: "completed",
      input: {},
      output: JSON.stringify({
        todos: [
          { content: "read", status: "completed" },
          { content: "write", status: "inProgress" },
          { content: "" },
        ],
      }),
      metadata: {},
      title: "work",
      time: { start: time + 1500, end: time + 1550 },
    },
  };
  const rows: Array<{ info: Message; parts: Part[] }> = [
    {
      info: user("prompt"),
      parts: [
        text("prompt", "Review "),
        { ...text("prompt", "hidden"), synthetic: true },
        { ...text("prompt", "this"), id: "last" },
      ],
    },
    {
      info: { ...assistant("summary"), summary: true },
      parts: [text("summary", "private summary")],
    },
    { info: { ...assistant("answer"), structured: { accepted: true } }, parts: [todo] },
    { info: user("cut"), parts: [text("cut", "later")] },
  ];
  server.routes[sessionPath] = () => ok(current);
  server.routes[`${sessionPath}/message`] = () => ok(rows);
  const result = await client.importSession(
    { providerHandleId: root, cwd },
    {
      config: { provider, cwd },
      storedConfig: { provider, cwd },
      launchContext: { wrap: ["offline-wrap", "--"], env: { PROJECT: "review" } },
    },
  );
  const { session } = result;
  const { close } = observe(session);
  expect(dedicated.mock.calls).toEqual([
    [{ wrap: ["offline-wrap", "--"], env: { PROJECT: "review" } }],
    [{ wrap: ["offline-wrap", "--"], env: { PROJECT: "review" } }],
  ]);
  expect(acquire.mock.calls).toEqual([]);
  expect(server.release).toHaveBeenCalledTimes(1);
  expect(result.config).toEqual({
    provider,
    cwd,
    title: "Saved review",
    modeId: "plan",
    model: "local/base",
  });
  expect(result.persistence).toEqual({
    provider,
    sessionId: root,
    nativeHandle: root,
    metadata: result.config,
  });
  expect(result.timeline).toEqual([
    {
      item: { type: "user_message", text: "Review this", messageId: "prompt" },
      timestamp: "2026-12-28T12:00:00.000Z",
    },
    {
      item: {
        type: "todo",
        items: [
          { text: "read", status: "completed", completed: true },
          { text: "write", status: "in_progress", completed: false },
        ],
      },
      timestamp: "2026-12-28T12:00:01.000Z",
    },
    {
      item: { type: "assistant_message", text: '{"accepted":true}', messageId: "answer" },
      timestamp: "2026-12-28T12:00:01.000Z",
    },
  ]);
  current.revert = { messageID: "cut", partID: "text-cut" };
  expect(timeline(await history(session))).toEqual([
    ...result.timeline.map((entry) => entry.item),
    { type: "user_message", messageId: "cut", text: "later" },
  ]);
  await close();
  expect(server.release).toHaveBeenCalledTimes(2);
  expect(server.listeners.size).toBe(0);
});

test("resume retries rejected permission rules, then recognizes the stored suffix and replays after a history read failure", async () => {
  const { client, server } = fixture();
  const rules: Session["permission"] = [
    { permission: "bash", pattern: "build *", action: "ask" },
    { permission: "bash", pattern: "clean", action: "deny" },
  ];
  const current = native();
  current.permission = [{ permission: "read", pattern: "*", action: "allow" }];
  const settings = {
    providerOptions: { permission: { bash: { "build *": "ask", clean: "deny" } } },
  };
  server.routes[sessionPath] = () => ok(current);
  const write = `PATCH /session/${root}`;
  server.routes[write] = () => error("permission policy locked");
  await expect(client.resumeSession(handle, settings)).rejects.toThrow(
    /Failed to apply OpenCode session permission rules: .*permission policy locked/,
  );
  expect(server.release).toHaveBeenCalledTimes(1);
  expect(server.listeners.size).toBe(0);
  server.routes[write] = () => ok(current);
  const restored = await client.resumeSession(handle, settings);
  await restored.close();
  current.permission = [{ permission: "read", pattern: "*", action: "allow" }, ...rules];
  const session = await client.resumeSession(handle, settings);
  const { close } = observe(session);
  expect(server.sent(write).map((call) => call.body)).toEqual([
    { permission: rules },
    { permission: rules },
  ]);
  server.routes[`${sessionPath}/message`] = () => error("branch unavailable");
  await expect(history(session)).rejects.toThrow(
    /Failed to load OpenCode session messages for root-a70: .*branch unavailable/,
  );
  server.routes[`${sessionPath}/message`] = () =>
    ok([{ info: user("kept"), parts: [text("kept", "back online")] }]);
  expect(timeline(await history(session))).toEqual([
    { type: "user_message", messageId: "kept", text: "back online" },
  ]);
  await close();
  expect(server.release).toHaveBeenCalledTimes(3);
});

test("model changes validate variants atomically and a multimodal turn follows the actual server model and metering", async () => {
  const { client, server } = fixture();
  server.routes["GET /agent"] = () =>
    ok([
      { name: "probe", mode: "subagent" },
      { name: "invisible", hidden: true, mode: "all" },
      { name: "review", mode: "primary", description: "  Check changes  ", color: "#123ABC" },
      { name: "author", mode: "all", description: "Write", color: "invalid" },
    ]);
  const session = await client.createSession({
    ...config,
    thinkingOptionId: "deep",
    systemPrompt: "Rules",
    daemonAppendSystemPrompt: "Preferences",
    pluginAppendSystemPrompt: ["Notes"],
  });
  const { events } = observe(session);
  if (!session.setModel || !session.setThinkingOption) throw new Error("Missing model selection");
  const modes = [
    { id: "author", label: "Author", icon: "Bot", description: "Write" },
    {
      id: "review",
      label: "Review",
      icon: "Bot",
      description: "Check changes",
      colorTier: "#123ABC",
    },
  ];
  await expect(session.getAvailableModes()).resolves.toEqual(modes);
  await expect(session.getAvailableModes()).resolves.toEqual(modes);
  expect(server.sent("GET /agent")).toHaveLength(1);
  await session.setMode("review");
  await session.setModel("local/family/vision");
  const selected = {
    provider,
    sessionId: root,
    model: "local/family/vision",
    modeId: "review",
    thinkingOptionId: "deep",
  };
  await expect(session.getRuntimeInfo()).resolves.toEqual(selected);
  await expect(session.setModel("local/missing")).rejects.toThrow(
    "OpenCode model unavailable: local/missing",
  );
  server.routes["GET /provider"] = () => error("offline");
  await expect(session.setModel("local/small")).rejects.toThrow(
    'Failed to fetch OpenCode providers: {"message":"offline"}',
  );
  await expect(session.getRuntimeInfo()).resolves.toEqual(selected);
  server.routes["GET /provider"] = () => ok(inventory);
  const schema = { type: "object", properties: { ok: { type: "boolean" } } };
  const { turnId } = await session.startTurn(
    [
      { type: "text", text: "look" },
      { type: "image", mimeType: "image/jpeg", data: "AA==" },
      { type: "image", mimeType: "image/png", data: "data:image/webp;base64,AQ==" },
    ],
    { outputSchema: schema, clientMessageId: "human" },
  );
  await nextTask();
  const messageID = server.promptId();
  expect(server.sent(promptPath)).toEqual([
    {
      route: promptPath,
      directory: cwd,
      body: {
        messageID,
        agent: "review",
        model: { providerID: "local", modelID: "family/vision" },
        variant: "deep",
        system: "Rules\n\nPreferences\n\nNotes",
        format: { type: "json_schema", schema },
        parts: [
          { type: "text", text: "look" },
          {
            type: "file",
            mime: "image/jpeg",
            url: "data:image/jpeg;base64,AA==",
            filename: "attachment-1.jpg",
          },
          {
            type: "file",
            mime: "image/webp",
            url: "data:image/webp;base64,AQ==",
            filename: "attachment-2.webp",
          },
        ],
      },
    },
  ]);
  server.message({ ...user(messageID), model: { providerID: "local", modelID: "family/vision" } });
  const reply = { ...assistant("result"), modelID: "small", structured: { ok: true } };
  server.message(reply);
  server.message(reply);
  server.part({
    type: "step-finish",
    sessionID: root,
    messageID: "result",
    id: "usage",
    reason: "stop",
    snapshot: "snap",
    cost: 0.25,
    tokens: { input: 20, output: 4, reasoning: 3, cache: { read: 7, write: 2 } },
  });
  server.idle();
  await nextTask();
  expect(timeline(events)).toEqual([
    {
      type: "user_message",
      text: "look\n[Image]\n[Image]",
      messageId: messageID,
      clientMessageId: "human",
    },
    { type: "assistant_message", messageId: "result", text: '{"ok":true}' },
  ]);
  expect(events.filter((e) => e.type === "model_changed")).toEqual([
    { type: "model_changed", provider, runtimeInfo: { ...selected, model: "local/small" } },
  ]);
  const usage = {
    inputTokens: 20,
    outputTokens: 4,
    cachedInputTokens: 7,
    totalCostUsd: 0.25,
    contextWindowUsedTokens: 36,
  };
  expect(events.slice(-2)).toEqual([
    { type: "usage_updated", provider, turnId, usage },
    { type: "turn_completed", provider, turnId, usage },
  ]);
  await session.setModel("local/small");
  await expect(session.getRuntimeInfo()).resolves.toEqual({
    ...selected,
    model: "local/small",
    thinkingOptionId: null,
  });
  await session.setThinkingOption("quick");
  await session.setModel(null);
  await expect(session.getRuntimeInfo()).resolves.toEqual({
    ...selected,
    model: null,
    thinkingOptionId: null,
  });
  expect(
    events.filter((e) => e.type === "thinking_option_changed").map((e) => e.thinkingOptionId),
  ).toEqual(["deep", null, null]);
});

test("a definitive steer rejection leaves permissions pending, while a successful replacement resolves both kinds and associates out-of-order echoes", async () => {
  const { server, client } = fixture();
  const session = await client.createSession(config);
  if (!session.steerActiveTurn) throw new Error("Missing steer support");
  const { events } = observe(session);
  const { turnId } = await session.startTurn("initial", { clientMessageId: "first" });
  server.routes["POST /permission/build/reply"] = () => ok(true);
  server.routes["POST /question/pick/reject"] = () => ok(true);
  server.send({ id: "permission", type: "permission.asked", properties: permission("build") });
  server.send({ id: "question", type: "question.asked", properties: question("pick") });
  await nextTask();
  const options = {
    expectedTurnId: turnId,
    clientMessageId: "second",
    clearPendingPermissions: true,
  };
  expect(session.getPendingPermissions().map((request) => request.id)).toEqual(["build", "pick"]);
  server.routes[promptPath] = () => error("runner missing", 404);
  await expect(session.steerActiveTurn("discard", options)).resolves.toEqual({
    status: "unavailable",
  });
  expect(session.getPendingPermissions().map((request) => request.id)).toEqual(["build", "pick"]);
  expect(server.sent("POST /permission/build/reply")).toEqual([]);
  server.routes[promptPath] = () => ok(true);
  await expect(session.steerActiveTurn("correction", options)).resolves.toEqual({
    status: "accepted",
  });
  expect(session.getPendingPermissions()).toEqual([]);
  const message = "The user answered with a message instead of approving. Their message follows.";
  expect(server.sent("POST /permission/build/reply")).toEqual([
    { route: "POST /permission/build/reply", directory: cwd, body: { reply: "reject", message } },
  ]);
  expect(server.sent("POST /question/pick/reject")).toEqual([
    { route: "POST /question/pick/reject", directory: cwd, body: null },
  ]);
  expect(events.filter((e) => e.type === "permission_resolved")).toEqual(
    ["build", "pick"].map((requestId) => ({
      provider,
      type: "permission_resolved",
      turnId,
      requestId,
      resolution: { behavior: "deny", message },
    })),
  );
  const first = server.promptId();
  const second = server.promptId(2);
  expect(new Set([first, server.promptId(1), second]).size).toBe(3);
  server.message(user(second));
  server.message(user(first));
  server.message(user(second));
  server.idle();
  await nextTask();
  expect(timeline(events)).toEqual([
    { type: "user_message", messageId: second, text: "correction", clientMessageId: "second" },
    { type: "user_message", messageId: first, text: "initial", clientMessageId: "first" },
  ]);
  await expect(stopAllowed(session)).resolves.toBe(true);
});

test("stream recovery keeps only the missing text and reasoning suffixes and ignores duplicates after the persisted part closes", async () => {
  const { client, server } = fixture();
  const session = await client.createSession(config);
  const { events } = observe(session);
  const { turnId } = await session.startTurn("inspect", { clientMessageId: "local" });
  await nextTask();
  const id = server.promptId();
  const reason: Part = {
    type: "reasoning",
    sessionID: root,
    messageID: "answer",
    id: "thought",
    text: "read docs",
    time: { start: time, end: time + 12 },
  };
  server.message(user(id));
  server.message(assistant("answer"));
  server.send({
    id: "thinking",
    type: "message.part.delta",
    properties: {
      sessionID: root,
      messageID: "answer",
      partID: "thought",
      field: "reasoning",
      delta: "read ",
    },
  });
  server.delta("answer", "first ");
  server.routes["GET /session/status"] = () => ok({ [root]: { type: "busy" } });
  server.routes[`${sessionPath}/message`] = () =>
    ok([
      { info: assistant("past"), parts: [text("past", "not this turn")] },
      { info: user(id), parts: [text(id, "inspect")] },
      { info: assistant("answer"), parts: [reason, text("answer", "first result")] },
    ]);
  server.gap();
  server.part(reason);
  server.part(text("answer", "first result"));
  server.delta("answer", "late");
  server.idle();
  await nextTask();
  expect(timeline(events)).toEqual([
    { type: "user_message", messageId: id, clientMessageId: "local", text: "inspect" },
    { type: "reasoning", text: "read " },
    { type: "assistant_message", text: "first ", messageId: "answer" },
    { type: "reasoning", text: "docs" },
    { type: "assistant_message", text: "result", messageId: "answer" },
  ]);
  expect(events.filter((e) => e.type === "timeline").map((e) => e.turnId)).toEqual([
    turnId,
    turnId,
    turnId,
    turnId,
    turnId,
  ]);
  expect(events.at(-1)).toEqual({ type: "turn_completed", provider, turnId });
  expect(server.sent(`${sessionPath}/message`)).toHaveLength(1);
});

test("an idle gap with no dispatch fails that turn; an older repair timer cannot settle its successor", async () => {
  const { client, server } = fixture();
  const session = await client.createSession(config);
  const { events } = observe(session);
  const first = await session.startTurn("missing dispatch");
  await nextTask();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  server.routes["GET /session/status"] = () => error("busy snapshot unavailable");
  server.gap();
  await nextTask();
  expect(events).toEqual([{ type: "turn_started", provider, turnId: first.turnId }]);
  server.routes["GET /session/status"] = () => ok({});
  server.routes[`${sessionPath}/message`] = () =>
    ok([{ info: user("older"), parts: [text("older", "previous turn")] }]);
  server.gap();
  await nextTask();
  expect(events.at(-1)).toEqual({
    type: "turn_failed",
    provider,
    turnId: first.turnId,
    error: "Active dispatch not found",
  });
  const second = await session.startTurn("next");
  await vi.advanceTimersByTimeAsync(101);
  expect(server.sent("GET /session/status")).toHaveLength(2);
  expect(server.sent(`${sessionPath}/message`)).toHaveLength(1);
  expect(events.at(-1)).toEqual({ type: "turn_started", provider, turnId: second.turnId });
  server.delta("recovered", "ready");
  server.idle();
  await nextTask();
  expect(events.slice(-2)).toEqual([
    {
      type: "timeline",
      provider,
      turnId: second.turnId,
      item: { type: "assistant_message", text: "ready", messageId: "recovered" },
    },
    { type: "turn_completed", provider, turnId: second.turnId },
  ]);
});

test("an interrupted tool is terminalized once even if both abort attempts fail; another Stop unblocks the queued prompt", async () => {
  const { client, server } = fixture();
  const session = await client.createSession(config);
  const { events } = observe(session);
  const first = await session.startTurn("start work");
  server.part({
    type: "tool",
    sessionID: root,
    messageID: "reply",
    id: "part",
    callID: "shell",
    tool: "bash",
    state: { status: "running", input: { command: "build docs" }, time: { start: time } },
  });
  await nextTask();
  server.routes[abortPath] = () => error("abort unavailable");
  await expect(session.interrupt()).rejects.toThrow("abort unavailable");
  expect(server.sent(abortPath)).toHaveLength(2);
  await expect(session.startTurn("premature")).rejects.toThrow("abort unavailable");
  expect(server.sent(promptPath)).toHaveLength(1);
  expect(events.filter((e) => e.type === "turn_canceled")).toEqual([]);
  const gate = latch();
  const entered = latch();
  server.routes[abortPath] = async () => {
    entered.release();
    await gate.promise;
    return ok(true);
  };
  const stop = session.interrupt();
  await entered.promise;
  const queued = session.startTurn("replacement");
  server.delta("reply", "late text");
  server.idle();
  await nextTask();
  expect(server.sent(promptPath)).toHaveLength(1);
  expect(events.at(-1)).toEqual({
    type: "turn_canceled",
    provider,
    turnId: first.turnId,
    reason: "interrupted",
  });
  gate.release();
  await stop;
  const second = await queued;
  server.delta("new", "fresh");
  server.idle();
  await nextTask();
  expect(server.sent(promptPath).map((c) => c.body)).toMatchObject([
    { parts: [{ text: "start work" }] },
    { parts: [{ text: "replacement" }] },
  ]);
  expect(timeline(events)).toMatchObject([
    {
      type: "tool_call",
      callId: "shell",
      status: "running",
      detail: { type: "shell", command: "build docs" },
    },
    {
      type: "tool_call",
      callId: "shell",
      status: "failed",
      error: { message: "Tool execution aborted" },
    },
    { type: "assistant_message", messageId: "new", text: "fresh" },
  ]);
  expect(events.filter((e) => e.type.startsWith("turn_"))).toEqual([
    { type: "turn_started", provider, turnId: first.turnId },
    { type: "turn_canceled", provider, turnId: first.turnId, reason: "interrupted" },
    { type: "turn_started", provider, turnId: second.turnId },
    { type: "turn_completed", provider, turnId: second.turnId },
  ]);
  await expect(stopAllowed(session)).resolves.toBe(true);
});

test("reconnecting for rewind distinguishes an unavailable server from a rejected revert and transfers ownership once", async () => {
  const { client, server, next, acquire } = fixture();
  const session = await client.resumeSession(handle);
  if (!session.revertBoth) throw new Error("OpenCode rewind missing");
  const { close, events } = observe(session);
  const { turnId } = await session.startTurn("old");
  await nextTask();
  server.exit();
  await nextTask();
  expect(events.at(-1)).toEqual({
    type: "turn_failed",
    provider,
    turnId,
    error: "offline server exited",
  });
  await expect(stopAllowed(session)).resolves.toBe(false);
  acquire
    .mockRejectedValueOnce(new Error("server unavailable"))
    .mockResolvedValueOnce(next.acquisition);
  await expect(session.revertBoth({ messageId: "entry" })).rejects.toMatchObject({
    name: "RewindNotAppliedError",
    message: "server unavailable",
  });
  expect(server.release).not.toHaveBeenCalled();
  const revert = `POST /session/${root}/revert`;
  next.routes[revert] = () => error("snapshot unavailable");
  await expect(session.revertBoth({ messageId: "entry" })).rejects.toMatchObject({
    name: "Error",
    message: '{"message":"snapshot unavailable"}',
  });
  expect(server.listeners.size).toBe(0);
  expect(server.release).toHaveBeenCalledTimes(1);
  expect(next.listeners.size).toBe(1);
  next.routes[revert] = () => ok({ ...native(), revert: { messageID: "entry" } });
  await expect(session.revertBoth({ messageId: "entry" })).resolves.toEqual({ kind: "at_target" });
  expect(next.sent(revert)).toEqual([
    { route: revert, directory: cwd, body: { messageID: "entry" } },
    { route: revert, directory: cwd, body: { messageID: "entry" } },
  ]);
  const retry = await session.startTurn("after rewind");
  server.delta("old", "ignore");
  next.delta("new", "ready");
  next.idle();
  await nextTask();
  expect(events.slice(-2)).toEqual([
    {
      type: "timeline",
      provider,
      turnId: retry.turnId,
      item: { type: "assistant_message", messageId: "new", text: "ready" },
    },
    { type: "turn_completed", provider, turnId: retry.turnId },
  ]);
  await close();
  expect(next.release).toHaveBeenCalledTimes(1);
  expect(next.listeners.size).toBe(0);
  expect(server.sent(abortPath)).toEqual([]);
  expect(next.sent(abortPath)).toHaveLength(1);
});

test("concurrent prompt starts share a replacement acquisition; close before it resolves releases both leases without new subscriptions", async () => {
  const { client, server, next, acquire } = fixture();
  const session = await client.createSession(config);
  const { close } = observe(session);
  await nextTask();
  server.exit();
  await nextTask();
  const gate = latch();
  const entering = latch();
  acquire.mockImplementationOnce(async () => {
    entering.release();
    await gate.promise;
    return next.acquisition;
  });
  const pending = session.startTurn("new prompt");
  const second = session.startTurn("another prompt");
  await entering.promise;
  expect(acquire).toHaveBeenCalledTimes(2);
  await close();
  gate.release();
  await expect(pending).rejects.toThrow("OpenCode session is closed");
  await expect(second).rejects.toThrow("OpenCode session is closed");
  expect([server.release.mock.calls.length, next.release.mock.calls.length]).toEqual([1, 1]);
  expect(next.listeners.size).toBe(0);
  expect(next.calls).toEqual([]);
  expect(server.sent(promptPath)).toEqual([]);
});

test("a failed MCP startup is retryable, a restored server receives its own registration, and the old server cannot submit more work", async () => {
  const { server, next, client, acquire } = fixture();
  const session = await client.createSession({
    ...config,
    mcpServers: {
      notes: {
        type: "stdio",
        command: "offline-notes",
        args: ["--sample"],
        env: { PROJECT: "docs" },
      },
    },
  });
  const { events } = observe(session);
  const route = "POST /mcp";
  server.routes[route] = () => ok({ notes: { status: "failed", error: "fixture unavailable" } });
  await expect(session.startTurn("initial")).rejects.toThrow(
    "Failed to add OpenCode MCP server 'notes': fixture unavailable",
  );
  expect(events).toEqual([]);
  expect(server.sent(promptPath)).toEqual([]);
  server.routes[route] = () => ok({ notes: { status: "failed", error: "already connected" } });
  await session.startTurn("retry");
  server.idle();
  await nextTask();
  await session.startTurn("same server");
  server.idle();
  await nextTask();
  const setup = {
    route,
    directory: cwd,
    body: {
      name: "notes",
      config: {
        type: "local",
        command: ["offline-notes", "--sample"],
        environment: { PROJECT: "docs" },
        enabled: true,
      },
    },
  };
  expect(server.sent(route)).toEqual([setup, setup]);
  next.routes[route] = () => ok({ notes: { status: "connected" } });
  acquire.mockResolvedValueOnce(next.acquisition);
  server.exit();
  await nextTask();
  await session.startTurn("reconnected");
  next.idle();
  await nextTask();
  expect(next.sent(route)).toEqual([setup]);
  expect(server.sent(promptPath)).toHaveLength(2);
  expect(next.sent(promptPath).map((c) => c.body)).toMatchObject([
    { parts: [{ type: "text", text: "reconnected" }] },
  ]);
  expect(events.filter((e) => e.type === "turn_completed")).toHaveLength(3);
});

function childFixture(server: Server) {
  const child: Session = {
    ...native(childId, childDir),
    parentID: root,
    title: "Check release",
    agent: "explore",
    model: { providerID: "local", id: "base", variant: "xhigh" },
  };
  server.routes[`${sessionPath}/children`] = () => ok([child]);
  server.routes[`GET /session/${childId}/children`] = () => ok([]);
  server.routes[`GET /session/${childId}/message`] = () => ok([]);
  return child;
}

test("child replay uses the retained branch and suppresses a live echo of the last hydrated frame, then tracks live activity and removal independently", async () => {
  const { server, client } = fixture();
  const child = childFixture(server);
  child.revert = { messageID: "discard" };
  const old = { ...assistant("old", childId), variant: "high" };
  const saved = text(old.id, "saved", childId);
  const entered = latch();
  const gate = latch();
  server.routes[`GET /session/${childId}/message`] = async () => {
    entered.release();
    await gate.promise;
    return ok([
      { info: old, parts: [saved] },
      { info: user("discard", childId), parts: [text("discard", "removed", childId)] },
    ]);
  };
  const session = await client.resumeSession(handle);
  const { events } = observe(session);
  await entered.promise;
  expect(children(events).map((event) => event.type)).toEqual(["upsert"]);
  gate.release();
  await nextTask();
  const hydrated = children(events);
  server.message(old);
  server.part(saved);
  await nextTask();
  const initial = children(events);
  expect(initial).toEqual(hydrated);
  expect(initial.filter((e) => e.type === "timeline")).toEqual([
    {
      type: "timeline",
      id: childId,
      item: { type: "assistant_message", text: "saved", messageId: "old" },
      timestamp: "2026-12-28T12:00:01.000Z",
    },
  ]);
  expect(initial[0]).toEqual({
    type: "upsert",
    id: childId,
    parentSubagentId: null,
    title: "explore",
    description: "Check release",
    cwd: childDir,
    status: "completed",
    subtitle: "explore · base · Extra High",
  });
  expect(
    initial.filter(
      (e) => e.type === "upsert" && e.subtitle === "reviewer · base · High · 20 tokens",
    ),
  ).toHaveLength(1);
  server.send(
    {
      type: "session.status",
      id: "active-child",
      properties: { sessionID: childId, status: { type: "busy" } },
    },
    childDir,
  );
  server.part(text("new", "next", childId));
  server.send(
    {
      type: "session.error",
      id: "child-error",
      properties: {
        sessionID: childId,
        error: { name: "UnknownError", data: { message: "failed" } },
      },
    },
    childDir,
  );
  server.send(
    {
      type: "session.deleted",
      id: "remove-child",
      properties: { sessionID: childId, info: child },
    },
    childDir,
  );
  server.part(text("stray", "late", childId));
  await nextTask();
  expect(children(events).slice(initial.length)).toEqual([
    { type: "upsert", id: childId, status: "running" },
    {
      type: "timeline",
      id: childId,
      item: { type: "assistant_message", messageId: "new", text: "next" },
    },
    { type: "upsert", id: childId, status: "failed" },
    { type: "remove", id: childId },
  ]);
  expect(events.filter((e) => e.type !== "provider_subagent")).toEqual([]);
});

test("recovery diffs blocking requests by directory and kind, retains the failed inventory and submits child answers only to its own directory", async () => {
  const { server, client } = fixture();
  const child = childFixture(server);
  const session = await client.createSession(config);
  const { events } = observe(session);
  await nextTask();
  server.send({ type: "permission.asked", id: "old", properties: permission("old") });
  server.send({ type: "question.asked", id: "held", properties: question("held") });
  server.routes["GET /permission"] = (call) =>
    ok(
      call.directory === childDir
        ? [permission("child-tool", childId)]
        : [permission("foreign", "unknown")],
    );
  server.routes["GET /question"] = (call) =>
    call.directory === childDir
      ? ok([question("child-question", childId)])
      : error("questions temporarily unavailable");
  server.gap();
  await nextTask();
  expect(session.getPendingPermissions().map((item) => item.id)).toEqual([
    "held",
    "child-tool",
    "child-question",
  ]);
  expect(events.filter((e) => e.type === "permission_resolved")).toEqual([
    { type: "permission_resolved", provider, requestId: "old", resolution: { behavior: "allow" } },
  ]);
  expect(server.sent("GET /question").map((call) => call.directory)).toEqual([cwd, childDir]);
  await expect(stopAllowed(session)).resolves.toBe(false);
  const toolReply = "POST /permission/child-tool/reply";
  const questionReply = "POST /question/child-question/reply";
  server.routes[toolReply] = () => ok(true);
  server.routes[questionReply] = () => ok(true);
  await session.respondToPermission("child-tool", {
    behavior: "allow",
    selectedActionId: "allow_always",
  });
  await session.respondToPermission("child-question", {
    behavior: "allow",
    updatedInput: { answers: { Targets: "docs, , tests, " } },
  });
  expect(server.sent(toolReply)).toEqual([
    { route: toolReply, directory: childDir, body: { reply: "always" } },
  ]);
  expect(server.sent(questionReply)).toEqual([
    { route: questionReply, directory: childDir, body: { answers: [["docs", "tests"], []] } },
  ]);
  await expect(session.respondToPermission("child-tool", { behavior: "deny" })).rejects.toThrow(
    "No pending permission request with id 'child-tool'",
  );
  server.routes["GET /permission"] = () => ok([]);
  server.routes["GET /question"] = () => ok([]);
  server.gap();
  await nextTask();
  expect(session.getPendingPermissions()).toEqual([]);
  expect(events.filter((e) => e.type === "permission_resolved").map((e) => e.requestId)).toEqual([
    "old",
    "child-tool",
    "child-question",
    "held",
  ]);
  server.send({
    type: "session.deleted",
    id: "remove",
    properties: { sessionID: childId, info: child },
  });
  await nextTask();
});

test("busy descendants and running terminals veto idle cleanup, and a failed child inspection must not authorize release", async () => {
  const { client, server } = fixture();
  const session = await client.createSession(config);
  onTestFinished(() => session.close());
  childFixture(server);
  const grandchild = { ...native("nested", childDir), parentID: childId };
  server.routes[`GET /session/${childId}/children`] = () => ok([grandchild]);
  server.routes["GET /session/nested/children"] = () => ok([]);
  server.routes["GET /session/status"] = (call) =>
    ok(call.directory === childDir ? { nested: { type: "busy" } } : {});
  await expect(stopAllowed(session)).resolves.toBe(false);
  expect(server.sent("GET /pty").map((call) => call.directory)).toEqual([cwd]);
  server.routes["GET /session/status"] = () => ok({});
  server.routes["GET /pty"] = (call) =>
    ok(call.directory === childDir ? [{ id: "term", status: "running" }] : []);
  await expect(stopAllowed(session)).resolves.toBe(false);
  server.routes["GET /pty"] = () => ok([]);
  server.routes["GET /session/nested/children"] = () => error("offline");
  await expect(stopAllowed(session)).rejects.toThrow("Unable to inspect OpenCode child sessions");
  server.routes["GET /session/nested/children"] = () => ok([]);
  const checkpoint = server.calls.length;
  await expect(stopAllowed(session)).resolves.toBe(true);
  expect(server.calls.slice(checkpoint).map((call) => [call.route, call.directory])).toEqual([
    ["GET /session/status", cwd],
    ["GET /pty", cwd],
    [`${sessionPath}/children`, cwd],
    ["GET /session/status", childDir],
    ["GET /pty", childDir],
    [`GET /session/${childId}/children`, childDir],
    ["GET /session/nested/children", childDir],
  ]);
});

test("a retry wake runs without a local prompt; auto-accept handles tools but leaves questions for the user and can be switched off live", async () => {
  const { client, server } = fixture();
  const session = await client.createSession(config);
  if (!session.applyOptions) throw new Error("live options missing");
  const { events } = observe(session);
  await session.setMode("full-access");
  await expect(session.getCurrentMode()).resolves.toBe("build");
  server.routes["POST /permission/auto/reply"] = () => ok(true);
  server.send({
    type: "session.status",
    id: "wake",
    properties: {
      sessionID: root,
      status: { type: "retry", attempt: 2, message: "  waiting  ", next: time },
    },
  });
  server.send({ type: "permission.asked", id: "auto", properties: permission("auto") });
  server.send({ type: "question.asked", id: "wait", properties: question("wait") });
  await nextTask();
  const start = events.find((e) => e.type === "turn_started");
  if (!start?.turnId) throw new Error("retry did not start a run");
  const { turnId } = start;
  expect(events.slice(0, 3)).toEqual([
    { type: "options_changed", provider, patch: { auto_accept: true } },
    { type: "turn_started", provider, turnId },
    {
      type: "timeline",
      provider,
      turnId,
      item: { type: "error", message: "Provider retry (attempt 2): waiting" },
    },
  ]);
  expect(server.sent("POST /permission/auto/reply").map((c) => c.body)).toEqual([
    { reply: "once" },
  ]);
  expect(session.getPendingPermissions().map((p) => p.id)).toEqual(["wait"]);
  await session.applyOptions({ auto_accept: false });
  server.send({ type: "permission.asked", id: "manual", properties: permission("manual") });
  await nextTask();
  expect(session.getPendingPermissions().map((p) => p.id)).toEqual(["wait", "manual"]);
  server.routes["POST /permission/manual/reply"] = () => ok(true);
  server.routes["POST /question/wait/reject"] = () => ok(true);
  await session.respondToPermission("manual", { behavior: "deny", message: "not needed" });
  await session.respondToPermission("wait", { behavior: "deny" });
  expect(server.sent("POST /permission/manual/reply").map((c) => c.body)).toEqual([
    { reply: "reject", message: "not needed" },
  ]);
  server.idle();
  await nextTask();
  expect(events.at(-1)).toEqual({ type: "turn_completed", provider, turnId });
  expect(server.sent(promptPath)).toEqual([]);
});
