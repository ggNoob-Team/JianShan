import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { z } from "zod";
import { createTempDirSync } from "../../../test-utils/temp-dir.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import type { AgentSessionConfig, AgentStreamEvent } from "../agent-sdk-types.js";
import { CodexAppServerAgentClient, CodexAppServerAgentSession } from "./codex-app-server-agent.js";
import {
  createFakeCodexAppServer,
  waitForNextEvent,
  type FakeCodexAppServer,
} from "./codex/test-utils/fake-app-server.js";

const provider = "codex";
const threadId = "thread-1";
const forkId = "forked-thread";
const original = { sessionId: threadId };
const threadParam = z.object({ threadId: z.string() });
const pageParam = z.object({ cursor: z.string().optional() });

type SessionArgs = ConstructorParameters<typeof CodexAppServerAgentSession>;
function fixture(
  server: FakeCodexAppServer,
  options: {
    resume?: SessionArgs[1];
    archived?: boolean;
    importing?: boolean;
    goals?: boolean;
    config?: Partial<AgentSessionConfig>;
    deps?: SessionArgs[4];
    replacement?: FakeCodexAppServer;
  } = {},
) {
  const home = createTempDirSync("codex-lifecycle-a70-");
  const cwd = join(home, "workspace");
  const servers = [server];
  if (options.replacement) servers.push(options.replacement);
  let index = 0;
  const session = new CodexAppServerAgentSession(
    { provider, cwd, modeId: "auto", ...options.config },
    options.resume ?? null,
    createTestLogger(),
    async () => {
      const next = servers[index++];
      if (!next) throw new Error("unexpected extra app-server launch");
      return next.child;
    },
    { environment: { CODEX_HOME: home }, codexHome: home, ...options.deps },
    false,
    options.goals ?? false,
    false,
    undefined,
    options.archived ? "history" : "interactive",
    { readImportedSettings: options.importing ?? false },
  );
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => {
    events.push(event);
  });
  onTestFinished(async () => {
    await session.close();
    for (const peer of servers) peer.assertNoErrors();
  });
  return { session, events, cwd, home };
}
function params(server: FakeCodexAppServer, method: string) {
  return server
    .requests()
    .filter((row) => row.method === method)
    .map((row) => row.params);
}
async function replay(session: CodexAppServerAgentSession) {
  const rows: AgentStreamEvent[] = [];
  for await (const row of session.streamHistory()) rows.push(row);
  return rows;
}
function user(id: string, text: string) {
  return { type: "userMessage", id, content: [{ type: "text", text }] };
}
function turn(id: string, text: string) {
  return { id: `turn-${id}`, items: [user(id, text)] };
}
async function finish(
  session: CodexAppServerAgentSession,
  server: FakeCodexAppServer,
  nativeId: string,
  thread = threadId,
) {
  const began = waitForNextEvent(session, "turn_started");
  server.startsTurn({ threadId: thread, turnId: nativeId });
  const started = await began;
  const ending = waitForNextEvent(session, "turn_completed");
  server.completeTurn({ threadId: thread });
  await expect(ending).resolves.toMatchObject({ provider, turnId: started.turnId });
}
async function command(session: CodexAppServerAgentSession, text: string) {
  const handler = session.tryHandleOutOfBand(text);
  if (!handler) throw new Error(`Unhandled command: ${text}`);
  const output: AgentStreamEvent[] = [];
  await handler.run({
    emit: (event) => {
      output.push(event);
    },
  });
  return output;
}
function status(text: string) {
  return [{ type: "timeline", provider, item: { type: "assistant_message", text: `${text}\n\n` } }];
}

test("a cycling archive cursor discards partial replay; reconnect stages image and message pages once and releases both readers", async () => {
  const paged = () => ({ thread: { historyMode: "paginated" } });
  const broken = createFakeCodexAppServer({
    "thread/read": paged,
    "thread/items/list": () => ({
      data: [{ turnId: "stale", item: user("old", "partial") }],
      nextCursor: "stuck",
    }),
  });
  const start = Date.parse("2026-12-20T08:10:00.000Z");
  const restored = createFakeCodexAppServer({
    "thread/read": paged,
    "thread/items/list": (input) => {
      const { cursor } = pageParam.parse(input);
      if (!cursor)
        return {
          nextCursor: "media",
          data: [
            {
              turnId: "one",
              startedAtMs: start,
              completedAtMs: start + 1,
              item: {
                ...user("prompt", "inspect images"),
                type: "UserMessage",
                client_id: "device-1",
              },
            },
            {
              turnId: "one",
              startedAtMs: start,
              completedAtMs: start + 1000,
              item: { type: "Reasoning", content: ["study", "compare"] },
            },
            {
              turnId: "one",
              item: { type: "ImageView", id: "view", path: "/synthetic/first draft.png" },
            },
          ],
        };
      return {
        nextCursor: null,
        data: [
          {
            turnId: "one",
            item: {
              type: "ImageGeneration",
              id: "preview",
              result: {
                url: "https://media.invalid/preview.png",
                saved_path: "/synthetic/local.png",
              },
            },
          },
          {
            turnId: "one",
            item: {
              type: "ImageGeneration",
              id: "link",
              result: "https://media.invalid/image.png",
            },
          },
          { turnId: "one", item: { type: "ImageGeneration", id: "empty", result: null } },
          {
            turnId: "one",
            item: {
              type: "AgentMessage",
              id: "answer",
              created_at: "2026-12-20T08:10:05Z",
              text: "complete",
            },
          },
        ],
      };
    },
  });
  const { session } = fixture(broken, { resume: original, archived: true, replacement: restored });
  await expect(session.connect()).rejects.toThrow(
    `Codex repeated history cursor for thread ${threadId}`,
  );
  expect(broken.child.stdin.writableEnded).toBe(true);
  expect(params(broken, "thread/items/list")).toHaveLength(2);
  await Promise.all([session.connect(), session.connect()]);
  expect(restored.child.stdin.writableEnded).toBe(true);
  expect(params(restored, "thread/items/list")).toEqual([
    { threadId, limit: 100, sortDirection: "asc" },
    { threadId, limit: 100, sortDirection: "asc", cursor: "media" },
  ]);
  const row = { type: "timeline", provider };
  await expect(replay(session)).resolves.toEqual([
    {
      ...row,
      timestamp: "2026-12-20T08:10:00.000Z",
      item: {
        type: "user_message",
        messageId: "prompt",
        clientMessageId: "device-1",
        text: "inspect images",
      },
    },
    {
      ...row,
      timestamp: "2026-12-20T08:10:01.000Z",
      item: { type: "reasoning", text: "study\ncompare" },
    },
    {
      ...row,
      item: {
        type: "assistant_message",
        messageId: "tool-image:view:0",
        text: "\n\n![Image](file:///synthetic/first%20draft.png)\n\n",
      },
    },
    {
      ...row,
      item: {
        type: "assistant_message",
        messageId: "tool-image:preview:0",
        text: "\n\n![Image](file:///synthetic/local.png)\n\n",
      },
    },
    {
      ...row,
      item: {
        type: "assistant_message",
        messageId: "tool-image:link:0",
        text: "\n\n![Image](https://media.invalid/image.png)\n\n",
      },
    },
    {
      ...row,
      timestamp: "2026-12-20T08:10:05Z",
      item: { type: "assistant_message", messageId: "answer", text: "complete" },
    },
  ]);
  await expect(replay(session)).resolves.toEqual([]);
  await expect(session.canStopRuntime()).resolves.toBe(true);
  expect(params(restored, "thread/resume")).toEqual([]);
  expect(params(restored, "thread/unarchive")).toEqual([]);
});

test("a concurrent unarchive winner still restores imported settings and strips stale collaboration instructions from the first prompt", async () => {
  let resumes = 0;
  const server = createFakeCodexAppServer({
    "model/list": () => ({
      data: [
        { id: "standard", isDefault: true, defaultReasoningEffort: "medium" },
        {
          id: "review",
          serviceTiers: [{ id: "priority", name: "Fast", description: "Priority lane" }],
        },
      ],
    }),
    "config/read": () => ({ config: { developer_instructions: "Local conventions" } }),
    "thread/resume": () => {
      if (++resumes === 1)
        throw new Error(
          `session ${threadId} is archived. Run \`codex unarchive ${threadId}\` to unarchive it first.`,
        );
      return {
        thread: { id: threadId, name: "   Native review  " },
        model: "review",
        reasoningEffort: "high",
        collaborationMode: {
          mode: "plan",
          settings: { model: "older", reasoning_effort: "low", developer_instructions: "Obsolete" },
        },
      };
    },
    "thread/unarchive": () => {
      throw new Error(`no archived rollout found for thread id ${threadId}`);
    },
  });
  const { session, cwd } = fixture(server, {
    resume: original,
    importing: true,
    config: { systemPrompt: "Session policy", providerOptions: { service_tier: "fast" } },
  });
  await session.connect();
  expect(session.nativeThreadName).toBe("Native review");
  expect(session.openOptionsPatch).toEqual({ plan_mode: true, service_tier: "priority" });
  expect(params(server, "thread/unarchive")).toEqual([{ threadId }]);
  const resume = {
    threadId,
    cwd,
    excludeTurns: true,
    developerInstructions: "Local conventions\n\nSession policy",
  };
  expect(params(server, "thread/resume")).toEqual([resume, resume]);
  await expect(session.getRuntimeInfo()).resolves.toEqual({
    provider,
    sessionId: threadId,
    model: "review",
    thinkingOptionId: "high",
    modeId: "auto",
    extra: { collaborationMode: "plan" },
  });
  await session.startTurn("check");
  expect(params(server, "turn/start")).toMatchObject([
    {
      threadId,
      cwd,
      model: "review",
      effort: "high",
      serviceTier: "priority",
      collaborationMode: {
        mode: "plan",
        settings: { model: "review", reasoning_effort: "high", developer_instructions: null },
      },
    },
  ]);
  await finish(session, server, "fake-turn-1");
  expect(params(server, "thread/inject_items")).toHaveLength(1);
});

test("a failed snapshot injection releases its connection; retry selects the saved custom provider and does not reinject on the next turn", async () => {
  const metadata = () => ({ thread: { modelProvider: "legacy", turns: [] } });
  const first = createFakeCodexAppServer({
    "thread/read": metadata,
    "thread/inject_items": () => ({ __jsonRpcError: { code: -32601, message: "not supported" } }),
  });
  const second = createFakeCodexAppServer({ "thread/read": metadata });
  const { session, cwd } = fixture(first, {
    replacement: second,
    resume: original,
    config: { systemPrompt: "Review changes" },
    deps: {
      customCodexConfig: {
        model_provider: "current",
        model_providers: { current: { name: "New" }, legacy: { name: "Old" } },
      },
    },
  });
  await expect(session.connect()).rejects.toThrow(
    "Update Codex to 0.121.0 or newer to apply agent instruction updates.",
  );
  expect(first.child.stdin.writableEnded).toBe(true);
  expect(session.id).toBe(threadId);
  await session.connect();
  const expected = {
    threadId,
    cwd,
    excludeTurns: true,
    developerInstructions: "Review changes",
    modelProvider: "legacy",
    config: {
      model_provider: "legacy",
      model_providers: { current: { name: "New" }, legacy: { name: "Old" } },
    },
  };
  expect(params(first, "thread/resume")).toEqual([expected]);
  expect(params(second, "thread/resume")).toEqual([expected]);
  expect(session.describePersistence()?.metadata).toMatchObject({
    threadId,
    paseoInstructionReceipt: { threadId, digest: expect.stringMatching(/^[0-9a-f]{64}$/) },
  });
  await session.startTurn("ready");
  await finish(session, second, "fake-turn-1");
  expect(params(second, "thread/inject_items")).toHaveLength(1);
  expect(params(second, "thread/start")).toEqual([]);
  await session.close();
  expect(second.child.stdin.writableEnded).toBe(true);
  expect(session.id).toBeNull();
  expect(session.usageSession()).toBeNull();
  await expect(session.connect()).rejects.toThrow("Codex app-server session is closed");
});

test("a failed rollback leaves the original usable; retry switches to the fork and invalidates the removed target", async () => {
  let attempts = 0;
  const server = createFakeCodexAppServer({
    "thread/read": (input) => ({
      thread: {
        turns:
          threadParam.parse(input).threadId === threadId
            ? [turn("keep", "before"), turn("cut", "after")]
            : [turn("keep", "before")],
      },
    }),
    "thread/rollback": () => {
      if (++attempts === 1) throw new Error("rollback unavailable");
      return { thread: { id: forkId, turns: [] } };
    },
  });
  const { session } = fixture(server, { resume: original });
  await session.connect();
  const before = session.describePersistence();
  await expect(session.revertConversation({ messageId: "cut" })).rejects.toMatchObject({
    name: "RewindNotAppliedError",
    message: "rollback unavailable",
  });
  expect(session.describePersistence()).toEqual(before);
  expect(session.id).toBe(threadId);
  await expect(session.revertConversation({ messageId: "cut" })).resolves.toEqual({
    kind: "at_target",
  });
  expect(params(server, "thread/rollback")).toEqual([
    { threadId: forkId, numTurns: 1 },
    { threadId: forkId, numTurns: 1 },
  ]);
  expect(session.describePersistence()).toMatchObject({
    provider,
    sessionId: forkId,
    nativeHandle: forkId,
    metadata: { threadId: forkId, paseoInstructionReceipt: { threadId: forkId } },
  });
  await expect(replay(session)).resolves.toEqual([
    {
      type: "timeline",
      provider,
      item: { type: "user_message", messageId: "keep", text: "before" },
    },
  ]);
  await expect(session.revertConversation({ messageId: "cut" })).rejects.toMatchObject({
    name: "RewindNotAppliedError",
    message: "Codex could not find user message cut in the current thread",
  });
  expect(params(server, "thread/fork")).toHaveLength(2);
  await session.startTurn("continue from fork");
  expect(params(server, "turn/start")).toMatchObject([{ threadId: forkId }]);
  await finish(session, server, "fake-turn-1", forkId);
});

test("when a fork succeeds but its first history read fails the cut is unreported and a new read recovers the switched thread", async () => {
  let unavailable = true;
  const server = createFakeCodexAppServer({
    "thread/read": (input) => {
      if (threadParam.parse(input).threadId === forkId && unavailable) {
        unavailable = false;
        throw new Error("temporarily offline");
      }
      return { thread: { historyMode: "paginated" } };
    },
    "thread/items/list": (input) => ({
      data:
        threadParam.parse(input).threadId === forkId
          ? [{ turnId: "one", item: user("keep", "kept") }]
          : [
              { turnId: "one", item: user("keep", "kept") },
              { turnId: "two", item: user("discard", "obsolete") },
            ],
    }),
  });
  const { session } = fixture(server, { resume: original });
  await expect(session.revertConversation({ messageId: "discard" })).resolves.toEqual({
    kind: "unreported",
  });
  expect(session.id).toBe(forkId);
  expect(params(server, "thread/fork")).toMatchObject([{ threadId, beforeTurnId: "two" }]);
  expect(server.recordedRollbacks).toEqual([]);
  await expect(replay(session)).resolves.toEqual([
    { type: "timeline", provider, item: { type: "user_message", messageId: "keep", text: "kept" } },
  ]);
  await expect(session.getRuntimeInfo()).resolves.toMatchObject({ sessionId: forkId });
  expect(params(server, "thread/fork")).toHaveLength(1);
});

test("a partial child-history outage does not retire previous child routes; the next complete refresh reconciles them", async () => {
  let snapshot: "initial" | "partial" | "recovered" = "initial";
  const child = (id: string) => ({
    type: "subAgentActivity",
    id: `spawn-${id}`,
    kind: "started",
    agentThreadId: id,
    agentPath: `/root/${id}`,
  });
  const server = createFakeCodexAppServer({
    "thread/read": (input) => {
      const target = threadParam.parse(input).threadId;
      if (target === threadId) {
        const items =
          snapshot === "initial" ? [child("editor"), child("reviewer")] : [child("reviewer")];
        return { thread: { turns: [{ items }] } };
      }
      if (snapshot === "partial") throw new Error("child history unavailable");
      return {
        thread: {
          turns: [
            {
              status: snapshot === "initial" ? "completed" : "failed",
              items: [
                { type: "agentMessage", id: `answer-${target}`, text: `${target} ${snapshot}` },
              ],
            },
          ],
        },
      };
    },
  });
  const { session } = fixture(server, { resume: original });
  await session.connect();
  const first = await replay(session);
  expect(first.filter((e) => e.type === "provider_subagent").map((e) => e.event)).toMatchObject([
    { type: "upsert", id: "editor", status: "completed" },
    { type: "timeline", id: "editor", item: { text: "editor initial" } },
    { type: "upsert", id: "reviewer", status: "completed" },
    { type: "timeline", id: "reviewer", item: { text: "reviewer initial" } },
  ]);
  snapshot = "partial";
  const partial = await replay(session);
  expect(partial.filter((e) => e.type === "provider_subagent").map((e) => e.event)).toEqual([
    {
      type: "upsert",
      id: "reviewer",
      description: "reviewer",
      title: "Reviewer",
      status: "completed",
      parentSubagentId: null,
      toolCallId: "spawn-reviewer",
    },
  ]);
  expect(partial.filter((e) => e.type === "timeline")).toMatchObject([
    { item: { type: "tool_call", callId: "spawn-reviewer", status: "completed" } },
  ]);
  snapshot = "recovered";
  const recovered = await replay(session);
  expect(recovered.filter((e) => e.type === "provider_subagent").map((e) => e.event)).toMatchObject(
    [
      { type: "upsert", id: "reviewer", status: "failed" },
      {
        type: "timeline",
        id: "reviewer",
        item: {
          type: "assistant_message",
          messageId: "answer-reviewer",
          text: "reviewer recovered",
        },
      },
      { type: "remove", id: "editor" },
    ],
  );
  expect(recovered.filter((e) => e.type === "timeline")).toMatchObject([
    {
      item: {
        type: "tool_call",
        callId: "spawn-reviewer",
        status: "failed",
        error: { message: "Sub-agent failed" },
      },
    },
  ]);
});

test("background terminal pages retain independent stop targets across a rejected termination and a successful retry", async () => {
  let removed = false;
  let attempts = 0;
  const server = createFakeCodexAppServer({
    "thread/backgroundTerminals/list": (input) =>
      pageParam.parse(input).cursor === "more"
        ? { data: removed ? [] : [{ command: "watch logs", processId: "p2" }], nextCursor: null }
        : { data: [{ command: "index files", processId: "p1" }], nextCursor: "more" },
    "thread/backgroundTerminals/terminate": () => {
      removed = ++attempts === 2;
      return { terminated: removed };
    },
  });
  const { session, events } = fixture(server, { resume: original });
  const available = waitForNextEvent(session, "background_work", (e) => e.items?.length === 2);
  await session.connect();
  const work = await available;
  const one = {
    id: '["thread-1","p1"]',
    kind: "shell",
    description: null,
    canStop: true,
    command: "index files",
  };
  const two = {
    id: '["thread-1","p2"]',
    kind: "shell",
    description: null,
    canStop: true,
    command: "watch logs",
  };
  expect(work.items).toEqual([one, two]);
  await expect(session.stopBackgroundWork(two.id)).rejects.toThrow(
    "Background terminal was not terminated",
  );
  await session.stopBackgroundWork(two.id);
  await expect(session.stopBackgroundWork(two.id)).rejects.toThrow(
    "Background terminal is no longer available",
  );
  expect(params(server, "thread/backgroundTerminals/terminate")).toEqual([
    { threadId, processId: "p2" },
    { threadId, processId: "p2" },
  ]);
  expect(events.filter((e) => e.type === "background_work").map((e) => e.items)).toEqual([
    [one, two],
    [one],
  ]);
  await expect(session.canStopRuntime()).resolves.toBe(false);
  await session.close();
  expect(events.at(-1)).toEqual({ type: "background_work", provider, items: null });
  await expect(session.stopBackgroundWork(one.id)).rejects.toThrow(
    "Background terminal is no longer available",
  );
});

test("closing while background stop awaits inventory confirmation invalidates the waiter and prevents late success", async () => {
  let confirmation = false;
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const checking = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const server = createFakeCodexAppServer({
    "thread/backgroundTerminals/list": async () => {
      if (!confirmation)
        return { data: [{ processId: "process", command: "watch assets" }], nextCursor: null };
      entered();
      await blocked;
      return { data: [], nextCursor: null };
    },
    "thread/backgroundTerminals/terminate": () => {
      confirmation = true;
      return { terminated: true };
    },
  });
  const { session, events } = fixture(server, { resume: original });
  const available = waitForNextEvent(session, "background_work", (e) => e.items?.length === 1);
  await session.connect();
  const [item] = (await available).items ?? [];
  if (!item) throw new Error("missing terminal");
  const stop = expect(session.stopBackgroundWork(item.id)).rejects.toThrow(
    "Background terminal connection changed",
  );
  await checking;
  await expect(session.canStopRuntime()).resolves.toBe(false);
  try {
    await session.close();
    await stop;
  } finally {
    release();
  }
  expect(params(server, "thread/backgroundTerminals/terminate")).toEqual([
    { threadId, processId: "process" },
  ]);
  expect(server.child.stdin.writableEnded).toBe(true);
  expect(events.filter((e) => e.type === "background_work").map((e) => e.items)).toEqual([
    [item],
    null,
  ]);
});

test("goal updates index resumed history once, surface a rejected pause and retry without starting a chat turn", async () => {
  const server = createFakeCodexAppServer({
    "thread/loaded/list": () => ({ data: [threadId] }),
    "thread/goal/set": vi
      .fn()
      .mockReturnValueOnce({})
      .mockReturnValueOnce({ __jsonRpcError: { code: -32000, message: "goal locked" } })
      .mockReturnValue({}),
    "thread/goal/clear": () => ({}),
  });
  const { session } = fixture(server, { resume: original, goals: true });
  await expect(command(session, "/goal")).resolves.toEqual(
    status("Usage: /goal <objective>|pause|resume|clear"),
  );
  expect(server.requests()).toEqual([]);
  await expect(command(session, "/goal  finish notes  ")).resolves.toEqual(
    status("Goal set: finish notes"),
  );
  await expect(command(session, "/goal pause")).resolves.toEqual(
    status("Failed to update goal: goal locked"),
  );
  await expect(command(session, "/goal PAUSE")).resolves.toEqual(status("Goal paused."));
  await expect(command(session, "/goal resume")).resolves.toEqual(status("Goal resumed."));
  await expect(command(session, "/goal clear")).resolves.toEqual(status("Goal cleared."));
  expect(params(server, "thread/read")).toEqual([
    { threadId, includeTurns: false },
    { threadId, includeTurns: true },
  ]);
  expect(params(server, "thread/goal/set")).toEqual([
    { threadId, objective: "finish notes", status: "active" },
    { threadId, status: "paused" },
    { threadId, status: "paused" },
    { threadId, status: "active" },
  ]);
  expect(params(server, "thread/goal/clear")).toEqual([{ threadId }]);
  expect(params(server, "thread/resume")).toEqual([]);
  expect(params(server, "turn/start")).toEqual([]);
});

test("a rejected manual compact does not tag automatic work; the retry closes once despite overlapping legacy and item completions", async () => {
  const server = createFakeCodexAppServer({
    "thread/compact/start": vi.fn().mockRejectedValueOnce(new Error("busy")).mockResolvedValue({}),
  });
  const { session, events } = fixture(server, { resume: original });
  await expect(command(session, "/compact")).resolves.toEqual(
    status("Failed to compact context: busy"),
  );
  const automatic = waitForNextEvent(
    session,
    "timeline",
    (e) => e.item.type === "compaction" && e.item.status === "completed",
  );
  server.startsCompaction({ threadId, itemId: "automatic" });
  server.completesCompaction({ threadId, itemId: "automatic" });
  await automatic;
  await expect(command(session, "/compact")).resolves.toEqual([]);
  const manual = waitForNextEvent(
    session,
    "timeline",
    (e) =>
      e.item.type === "compaction" && e.item.status === "completed" && e.item.trigger === "manual",
  );
  server.startsCompaction({ threadId, itemId: "manual" });
  server.completesCompaction({ threadId, itemId: "older" });
  server.completesCompaction({ threadId, itemId: "manual" });
  await manual;
  server.child.stdout.write(
    `${JSON.stringify({ method: "thread/compacted", params: { threadId } })}\n`,
  );
  await session.startTurn("continue");
  await finish(session, server, "fake-turn-1");
  expect(
    events.flatMap((e) => (e.type === "timeline" && e.item.type === "compaction" ? [e.item] : [])),
  ).toEqual([
    { type: "compaction", status: "loading" },
    { type: "compaction", status: "completed" },
    { type: "compaction", status: "loading", trigger: "manual" },
    { type: "compaction", status: "completed", trigger: "manual" },
  ]);
  expect(params(server, "thread/compact/start")).toEqual([{ threadId }, { threadId }]);
});

test("schema validation rejects an invalid nested prompt before submission, then a corrected turn preserves a dotted MCP table", async () => {
  const server = createFakeCodexAppServer();
  const { session } = fixture(server, {
    config: {
      mcpServers: {
        "team.docs": {
          type: "http",
          url: "https://docs.invalid/mcp",
          headers: { "X-Project": "notes" },
        },
        local: { type: "stdio", command: "synthetic-bridge", args: ["--fixture"] },
      },
    },
  });
  await expect(
    session.startTurn("invalid", {
      outputSchema: {
        type: "object",
        properties: {
          records: { type: "array", items: { type: "object", additionalProperties: true } },
        },
      },
    }),
  ).rejects.toThrow(
    "Codex structured outputs require $.properties.records.items to set additionalProperties to false for object schemas.",
  );
  expect(params(server, "turn/start")).toEqual([]);
  const schema = {
    type: "object",
    properties: {
      records: { type: "array", items: { $ref: "#/$defs/record" } },
      summary: {
        anyOf: [{ type: "object", properties: { title: { type: "string" } } }, { type: "null" }],
      },
    },
    required: ["summary"],
    $defs: { record: { type: "object", properties: { id: { type: "integer" } } } },
  };
  const before = structuredClone(schema);
  await session.startTurn("valid", { outputSchema: schema });
  expect(schema).toEqual(before);
  expect(params(server, "thread/start")).toHaveLength(1);
  const table = {
    mcp_servers: {
      "team.docs": { url: "https://docs.invalid/mcp", http_headers: { "X-Project": "notes" } },
      local: { command: "synthetic-bridge", args: ["--fixture"] },
    },
  };
  expect(params(server, "thread/start")).toMatchObject([{ config: table }]);
  const [sent] = params(server, "turn/start");
  const parsed = z.object({ config: z.unknown(), outputSchema: z.unknown() }).parse(sent);
  expect(parsed.config).toEqual(table);
  expect(parsed.outputSchema).toEqual({
    type: "object",
    required: ["summary", "records"],
    additionalProperties: false,
    properties: {
      records: { type: "array", items: { $ref: "#/$defs/record" } },
      summary: {
        anyOf: [
          {
            type: "object",
            properties: { title: { type: "string" } },
            required: ["title"],
            additionalProperties: false,
          },
          { type: "null" },
        ],
      },
    },
    $defs: {
      record: {
        type: "object",
        properties: { id: { type: "integer" } },
        required: ["id"],
        additionalProperties: false,
      },
    },
  });
  await finish(session, server, "fake-turn-1");
});

test("failed skill discovery uses workspace precedence, then a successful refresh replaces the fallback without dropping custom prompts", async () => {
  let discovery = false;
  const server = createFakeCodexAppServer({
    "skills/list": () => {
      if (!discovery) throw new Error("old app-server");
      return {
        data: [
          {
            skills: [
              {
                name: "native",
                path: "/synthetic/native/SKILL.md",
                description: "Native skill",
                enabled: true,
              },
            ],
          },
        ],
      };
    },
  });
  const { session, home, cwd } = fixture(server);
  const project = join(cwd, ".codex", "skills", "local");
  const global = join(home, "skills", "fallback");
  const prompts = join(home, "prompts");
  await mkdir(project, { recursive: true });
  await mkdir(global, { recursive: true });
  await mkdir(prompts);
  await writeFile(join(project, "SKILL.md"), "---\nname: audit\ndescription: Project audit\n---\n");
  await writeFile(join(global, "SKILL.md"), "---\nname: audit\ndescription: Global audit\n---\n");
  await writeFile(
    join(prompts, "summary.md"),
    "---\n# local\ndescription: 'Team summary'\nargument_hint: '[group]'\n---\nGroup: $GROUP | Note: $1 | Missing: $3 | Price: $$5",
  );
  const compact = {
    name: "compact",
    description: "Summarize conversation to prevent hitting the context limit",
    argumentHint: "",
    kind: "command",
  };
  const summary = {
    name: "prompts:summary",
    description: "Team summary",
    argumentHint: "[group]",
    kind: "command",
  };
  await expect(session.listCommands()).resolves.toEqual([
    { name: "audit", description: "Project audit", argumentHint: "", kind: "skill" },
    compact,
    summary,
  ]);
  discovery = true;
  await expect(session.listCommands()).resolves.toEqual([
    compact,
    { name: "native", description: "Native skill", argumentHint: "", kind: "skill" },
    summary,
  ]);
  await session.startTurn('/prompts:summary GROUP="Review Team" "A\\tB\\n$GROUP"');
  expect(params(server, "turn/start")).toMatchObject([
    {
      input: [
        {
          type: "text",
          text: "Group: Review Team | Note: A\tB\n$GROUP | Missing:  | Price: $5",
          text_elements: [],
        },
      ],
    },
  ]);
  await finish(session, server, "fake-turn-1");
});

test("an overlapping patch failure retains its own diff and diagnostic while a second file succeeds in the same turn", async () => {
  const server = createFakeCodexAppServer();
  const { session, cwd, events } = fixture(server);
  const { turnId } = await session.startTurn("edit both");
  const began = waitForNextEvent(session, "turn_started");
  server.startsTurn({ threadId, turnId: "fake-turn-1" });
  await began;
  const changes = [
    { file_path: join(cwd, "notes.md"), kind: "modify", unified_diff: "@@\n-previous\n+revised\n" },
  ];
  const patch = (type: "patch_apply_begin" | "patch_apply_end") =>
    server.child.stdout.write(
      `${JSON.stringify({ method: `codex/event/${type}`, params: { threadId, msg: { type, call_id: "failed-edit", changes, ...(type === "patch_apply_end" ? { success: false, stderr: "  conflict on line 2  " } : {}) } } })}\n`,
    );
  patch("patch_apply_begin");
  server.appliesLegacyPatch({
    threadId,
    callId: "saved-edit",
    path: join(cwd, "saved.md"),
    diff: "@@\n-first\n+second\n",
  });
  patch("patch_apply_end");
  const ending = waitForNextEvent(session, "turn_completed");
  server.completeTurn();
  await ending;
  const failed = {
    type: "tool_call",
    callId: "failed-edit",
    name: "apply_patch",
    detail: { type: "edit", filePath: "notes.md", unifiedDiff: "@@\n-previous\n+revised" },
  };
  const success = {
    type: "tool_call",
    callId: "saved-edit",
    name: "apply_patch",
    detail: { type: "edit", filePath: "saved.md", unifiedDiff: "@@\n-first\n+second" },
  };
  expect(events.filter((e) => e.type === "timeline")).toMatchObject([
    { turnId, item: { ...failed, status: "running", error: null } },
    { turnId, item: { ...success, status: "running", error: null } },
    { turnId, item: { ...success, status: "completed", error: null } },
    { turnId, item: { ...failed, status: "failed", error: { message: "conflict on line 2" } } },
  ]);
});

test("workspace discovery skips foreign and cwd-less rows across pages, de-duplicates moving threads and releases the listing transport", async () => {
  const cwd = createTempDirSync("codex-window-a70-");
  const server = createFakeCodexAppServer({
    "thread/list": (input) => {
      const { cursor } = pageParam.parse(input);
      if (!cursor)
        return {
          data: [
            { id: "missing" },
            { id: "outside", cwd: join(cwd, "other") },
            { id: "one", cwd, name: "  ", preview: "first message", createdAt: 13 },
          ],
          nextCursor: "more",
        };
      return {
        data: [
          { id: "one", cwd, name: "older version" },
          { id: "two", cwd, name: "Named thread", preview: "last preview", updatedAt: 17 },
        ],
        nextCursor: null,
      };
    },
  });
  const client = new CodexAppServerAgentClient(
    createTestLogger(),
    { env: { CODEX_HOME: cwd } },
    {
      appServerProcess: {
        resolvePrefix: async () => ({ command: "offline", args: [] }),
        spawn: () => server.child,
      },
    },
  );
  await expect(client.listImportableSessions({ cwd, limit: 2, scanLimit: 3 })).resolves.toEqual([
    {
      providerHandleId: "one",
      cwd,
      title: "first message",
      firstPromptPreview: "first message",
      lastPromptPreview: "first message",
      lastActivityAt: new Date(13000),
    },
    {
      providerHandleId: "two",
      cwd,
      title: "Named thread",
      firstPromptPreview: "last preview",
      lastPromptPreview: "last preview",
      lastActivityAt: new Date(17000),
    },
  ]);
  expect(params(server, "thread/list")).toEqual([
    { limit: 50, sortKey: "updated_at", cwd },
    { limit: 47, sortKey: "updated_at", cwd, cursor: "more" },
  ]);
  expect(params(server, "thread/read")).toEqual([]);
  expect(server.child.stdin.writableEnded).toBe(true);
  server.assertNoErrors();
});
