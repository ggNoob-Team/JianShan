import { mkdirSync, writeFileSync, utimesSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pino from "pino";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type {
  NonNullableUsage,
  Query,
  SDKMessage,
  SDKUserMessage,
  SDKUserMessageReplay,
  SDKAssistantMessage,
  SDKPartialAssistantMessage,
  SDKResultSuccess,
} from "@anthropic-ai/claude-agent-sdk";
import { createTempDirSync } from "../../../../test-utils/temp-dir.js";
import {
  RewindNotAppliedError,
  type AgentSession,
  type AgentStreamEvent,
  type AgentSessionConfig,
} from "../../agent-sdk-types.js";
import { collectSessionTurnEvents } from "../test-utils/session-stream-adapter.js";
import { ClaudeAgentClient } from "./agent.js";
import type { ClaudeQueryFactory } from "./query.js";
import type { ClaudeRewindSdk } from "./rewind.js";
import { claudeProjectDirSync } from "./project-dir.js";

const sessionId = "10000000-0000-4000-8000-000000000001";
const secondId = "10000000-0000-4000-8000-000000000002";
const firstUser = "20000000-0000-4000-8000-000000000001";
const firstReply = "20000000-0000-4000-8000-000000000002";
const secondUser = "20000000-0000-4000-8000-000000000003";
const thirdUser = "20000000-0000-4000-8000-000000000004";
const timestamp = "2026-01-02T03:04:05.000Z";
const model = "claude-opus-5-6";
const version = "2.1.354";

// Resume and discovery must not fall through to the real CLI even on an error path.
function sandbox() {
  const root = createTempDirSync("claude-lifecycle-");
  const cwd = join(root, "repo");
  const configDir = join(root, "config");
  mkdirSync(cwd);
  mkdirSync(configDir);
  const env = { HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: configDir, PATH: "" };
  vi.stubGlobal(
    "process",
    new Proxy(process, {
      get(target, key) {
        return key === "env" ? env : Reflect.get(target, key);
      },
    }),
  );
  const opened: AgentSession[] = [];
  onTestFinished(async () => {
    try {
      for (const session of opened) await session.close();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
  const queryFactory = vi.fn<ClaudeQueryFactory>(() => {
    throw new Error("unexpected Claude query");
  });
  const discoverModels = vi
    .fn<NonNullable<ConstructorParameters<typeof ClaudeAgentClient>[0]["discoverModels"]>>()
    .mockResolvedValue([]);
  const resolveVersion = vi.fn(async () => version);
  const forkSession = vi
    .fn<ClaudeRewindSdk["forkSession"]>()
    .mockResolvedValue({ sessionId: secondId });
  const client = new ClaudeAgentClient({
    logger: pino({ level: "silent" }),
    runtimeSettings: { env },
    queryFactory,
    discoverModels,
    resolveBinary: async () => join(root, "offline-claude"),
    resolveVersion,
    rewindSdk: { forkSession },
  });
  const config = { provider: "claude", cwd, model } satisfies AgentSessionConfig;
  function write(id: string, records: readonly unknown[], directory = cwd) {
    const project = claudeProjectDirSync(directory, { configDir });
    mkdirSync(project, { recursive: true });
    const file = join(project, `${id}.jsonl`);
    writeFileSync(
      file,
      records
        .map((record) => (typeof record === "string" ? record : JSON.stringify(record)))
        .join("\n"),
    );
    return file;
  }
  async function resume(id = sessionId) {
    const session = await client.resumeSession({
      provider: "claude",
      sessionId: id,
      nativeHandle: id,
      metadata: { cwd, model },
    });
    opened.push(session);
    return session;
  }
  async function create(overrides: Partial<AgentSessionConfig> = {}) {
    const session = await client.createSession({ ...config, ...overrides });
    opened.push(session);
    return session;
  }
  return {
    client,
    cwd,
    configDir,
    config,
    queryFactory,
    discoverModels,
    resolveVersion,
    forkSession,
    create,
    resume,
    write,
  };
}

function message(type: "user" | "assistant", uuid: string, content: unknown) {
  return { type, uuid, sessionId, timestamp, message: { role: type, content } };
}
async function history(session: AgentSession) {
  const rows: AgentStreamEvent[] = [];
  for await (const event of session.streamHistory()) rows.push(event);
  return rows;
}
function items(events: AgentStreamEvent[]) {
  return events.flatMap((event) => (event.type === "timeline" ? [event.item] : []));
}

describe("offline Claude transcript discovery and replay", () => {
  it("uses the fork filename, ranks by mtime, isolates cached previews and rescans an updated transcript", async () => {
    const f = sandbox();
    expect(await f.client.listImportableSessions()).toEqual([]);
    const other = join(f.cwd, "other");
    mkdirSync(other);
    const old = f.write(
      sessionId,
      [{ ...message("user", firstUser, "old prompt"), cwd: other }],
      other,
    );
    utimesSync(old, new Date(timestamp), new Date(timestamp));
    const first = {
      ...message("user", firstUser, [{ type: "text", text: "  inspect repo  " }]),
      cwd: f.cwd,
    };
    const latest = f.write(secondId, [
      "{bad json",
      first,
      { type: "ai-title", aiTitle: "automatic" },
      { type: "custom-title", customTitle: "  named fork " },
      {
        ...message("user", secondUser, "background notice"),
        origin: { kind: "task-notification" },
      },
      { ...message("user", secondUser, "private"), isSidechain: true },
      { type: "assistant", message: { content: "x".repeat(70000) } },
      message("user", thirdUser, "next prompt"),
    ]);
    const newer = new Date("2026-01-03T03:04:05.000Z");
    utimesSync(latest, newer, newer);
    const rows = await f.client.listImportableSessions();
    expect(rows).toEqual([
      {
        providerHandleId: secondId,
        cwd: f.cwd,
        title: "named fork",
        firstPromptPreview: "inspect repo",
        lastPromptPreview: "next prompt",
        lastActivityAt: newer,
      },
      {
        providerHandleId: sessionId,
        cwd: other,
        title: "old prompt",
        firstPromptPreview: "old prompt",
        lastPromptPreview: "old prompt",
        lastActivityAt: new Date(timestamp),
      },
    ]);
    rows[0].lastActivityAt.setTime(0);
    expect(await f.client.listImportableSessions({ cwd: f.cwd, limit: 1 })).toEqual([
      { ...rows[0], lastActivityAt: newer },
    ]);
    f.write(secondId, [first, { type: "ai-title", aiTitle: "rescanned" }]);
    expect(await f.client.listImportableSessions({ cwd: f.cwd })).toMatchObject([
      { providerHandleId: secondId, title: "rescanned", lastPromptPreview: "inspect repo" },
    ]);
    const stopped = new AbortController();
    const cause = new Error("listing cancelled");
    stopped.abort(cause);
    await expect(f.client.listImportableSessions({ signal: stopped.signal })).rejects.toBe(cause);
    expect(f.queryFactory).not.toHaveBeenCalled();
  });

  it("imports the last usable rename across a large record, not the generated title or a sidechain rename", async () => {
    const f = sandbox();
    f.write(sessionId, [
      { ...message("user", firstUser, "root prompt"), cwd: f.cwd },
      { type: "custom-title", customTitle: "original" },
      { type: "custom-title", customTitle: "  renamed by user  " },
      { type: "api-request-blob", message: { content: "a".repeat(140000) } },
      { type: "custom-title", customTitle: "private sidechain", isSidechain: true },
      { type: "ai-title", aiTitle: "generated" },
      '{"type":"custom-title"',
    ]);
    const imported = await f.client.importSession(
      { cwd: f.cwd, providerHandleId: sessionId },
      { config: f.config, storedConfig: f.config },
    );
    expect(imported.config.title).toBe("renamed by user");
    expect(imported.timeline.map((entry) => entry.item)).toEqual([
      { type: "user_message", text: "root prompt", messageId: firstUser },
    ]);
    expect(f.queryFactory).not.toHaveBeenCalled();
  });

  it("recovers a moved transcript once, retaining message anchors, goal acknowledgement and compaction but not internal records", async () => {
    const f = sandbox();
    await expect(f.client.resumeSession({ provider: "claude", sessionId })).rejects.toThrow(
      "Claude resume requires the original working directory in metadata",
    );
    expect(await history(await f.resume())).toEqual([]);
    const previous = join(f.cwd, "previous");
    mkdirSync(previous);
    f.write(
      sessionId,
      [
        message("user", firstUser, "check"),
        "not-json",
        { type: "api-request-blob", message: { content: "hidden" } },
        {
          type: "system",
          subtype: "local_command",
          uuid: "ack",
          commandRun: { command: "goal" },
          content: "<local-command-stdout>Goal set: audit</local-command-stdout>",
        },
        message("assistant", firstReply, [
          { type: "thinking", thinking: "inspect" },
          { type: "text", text: "answer" },
        ]),
        {
          type: "system",
          subtype: "compact_boundary",
          compact_metadata: { trigger: "manual", pre_tokens: 809 },
        },
        { ...message("user", secondUser, "compressed history"), isCompactSummary: true },
      ],
      previous,
    );
    const resumed = await f.resume();
    const events = await history(resumed);
    expect(items(events)).toEqual([
      { type: "user_message", text: "check", messageId: firstUser },
      { type: "assistant_message", text: "Goal set: audit", messageId: "ack" },
      { type: "reasoning", text: "inspect" },
      { type: "assistant_message", text: "answer", messageId: firstReply },
      { type: "compaction", status: "completed", trigger: "manual", preTokens: 809 },
    ]);
    expect(events[0]).toMatchObject({ type: "timeline", provider: "claude", timestamp });
    expect(await history(resumed)).toEqual([]);
    expect(resumed.describePersistence()).toMatchObject({
      sessionId,
      nativeHandle: sessionId,
      metadata: { cwd: f.cwd },
    });
    expect(f.queryFactory).not.toHaveBeenCalled();
  });

  it("pairs interleaved persisted file calls by id, preserves failures, and hides handback protocol records", async () => {
    const f = sandbox();
    const file = join(f.cwd, "notes.md");
    f.write(sessionId, [
      message("assistant", firstReply, [
        {
          type: "tool_use",
          id: "write",
          name: "Write",
          input: { file_path: file, content: "first" },
        },
        {
          type: "tool_use",
          id: "edit",
          name: "Edit",
          input: { file_path: file, old_string: "first", new_string: "second" },
        },
        {
          type: "tool_use",
          id: "read",
          name: "Read",
          input: { file_path: file, offset: 2, limit: 1 },
        },
        {
          type: "tool_use",
          id: "report",
          name: "SubagentHandback",
          input: { message: "Audit finished" },
        },
      ]),
      message("user", firstUser, [
        { type: "tool_result", tool_use_id: "report", content: "received" },
        { type: "tool_result", tool_use_id: "read", content: "second" },
        { type: "tool_result", tool_use_id: "edit", is_error: true, content: "stale edit" },
        { type: "tool_result", tool_use_id: "write", content: "ok" },
      ]),
    ]);
    const timeline = items(await history(await f.resume()));
    expect(timeline.filter((item) => item.type !== "tool_call")).toEqual([
      { type: "assistant_message", text: "Audit finished" },
    ]);
    const tools = timeline.filter((item) => item.type === "tool_call");
    expect(tools.map((tool) => [tool.callId, tool.name, tool.status])).toEqual([
      ["write", "Write", "running"],
      ["edit", "Edit", "running"],
      ["read", "Read", "running"],
      ["read", "Read", "completed"],
      ["edit", "Edit", "failed"],
      ["write", "Write", "completed"],
    ]);
    expect(tools[3].detail).toEqual({
      type: "read",
      filePath: file,
      offset: 2,
      limit: 1,
      content: "second",
    });
    expect(tools[4]).toMatchObject({
      detail: { type: "edit", filePath: file, oldString: "first", newString: "second" },
      error: { content: "stale edit", is_error: true },
    });
    expect(tools[5].detail).toEqual({ type: "write", filePath: file, content: "first" });
  });

  it("preserves the original session after a fork error and retries at the last answered turn, skipping an unanswered prompt", async () => {
    const f = sandbox();
    const kept = [message("user", firstUser, "first"), message("assistant", firstReply, "answer")];
    const path = f.write(sessionId, [
      ...kept,
      message("user", secondUser, "no reply"),
      message("user", thirdUser, "remove"),
    ]);
    const original = readFileSync(path, "utf8");
    f.write(secondId, kept);
    const session = await f.resume();
    if (!session.revertConversation) throw new Error("Missing Claude rewind");
    await expect(session.revertConversation({ messageId: "untracked" })).rejects.toBeInstanceOf(
      RewindNotAppliedError,
    );
    expect(f.forkSession).not.toHaveBeenCalled();
    f.forkSession.mockRejectedValueOnce(new Error("transcript busy"));
    await expect(session.revertConversation({ messageId: thirdUser })).rejects.toMatchObject({
      name: "RewindNotAppliedError",
      message: "transcript busy",
    });
    expect(session.describePersistence()?.sessionId).toBe(sessionId);
    await expect(session.revertConversation({ messageId: thirdUser })).resolves.toEqual({
      kind: "after",
      retainedMessageId: firstUser,
    });
    expect(f.forkSession.mock.calls).toEqual([
      [sessionId, { upToMessageId: firstReply, transcriptPath: path }],
      [sessionId, { upToMessageId: firstReply, transcriptPath: path }],
    ]);
    expect(session.describePersistence()?.sessionId).toBe(secondId);
    expect(items(await history(session))).toEqual([
      { type: "user_message", text: "first", messageId: firstUser },
      { type: "assistant_message", text: "answer", messageId: firstReply },
    ]);
    expect(readFileSync(path, "utf8")).toBe(original);
    expect(f.queryFactory).not.toHaveBeenCalled();
  });
});

describe("Claude discovery through the client", () => {
  it("keeps settings models on probe failure, then enables newly confirmed models and refreshes config", async () => {
    const f = sandbox();
    const settings = join(f.configDir, "settings.json");
    writeFileSync(
      settings,
      JSON.stringify({
        model: " custom ",
        env: { ANTHROPIC_MODEL: "custom", ANTHROPIC_DEFAULT_HAIKU_MODEL: "tiny" },
      }),
    );
    f.resolveVersion.mockRejectedValueOnce(new Error("version unavailable"));
    f.discoverModels.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([
      {
        value: "alias",
        resolvedModel: "claude-mythos-5-2",
        displayName: "Mythos",
        description: "test",
      },
    ]);
    const activities: string[] = [];
    const context = {
      signal: new AbortController().signal,
      runActivity<T>(name: string, run: () => Promise<T>) {
        activities.push(name);
        return run();
      },
    };
    const partial = await f.client.fetchCatalog({ scope: "global", force: false }, context);
    expect(partial.incomplete).toBe(true);
    expect(partial.models.map((row) => row.id)).not.toContain("claude-mythos-5-2");
    expect(partial.models.filter((row) => ["custom", "tiny"].includes(row.id))).toMatchObject([
      { id: "custom", description: "From Claude settings.json model" },
      { id: "tiny", description: "From Claude settings.json env.ANTHROPIC_DEFAULT_HAIKU_MODEL" },
    ]);
    writeFileSync(settings, JSON.stringify({ model: "replacement" }));
    const recovered = await f.client.fetchCatalog(
      { scope: "workspace", cwd: f.cwd, force: true },
      context,
    );
    expect(recovered).not.toHaveProperty("incomplete");
    expect(recovered.models.find((row) => row.id === "claude-mythos-5-2")).toMatchObject({
      label: "Mythos 5.2",
      defaultThinkingOptionId: "medium",
    });
    expect(recovered.models.filter((row) => row.isDefault).map((row) => row.id)).toEqual([model]);
    expect(
      recovered.models
        .filter((row) => ["custom", "tiny", "replacement"].includes(row.id))
        .map((row) => row.id),
    ).toEqual(["replacement"]);
    expect(activities).toEqual(["version", "models", "settings", "version", "models", "settings"]);
    expect(
      await f.client.getCatalogCacheKey({ scope: "workspace", cwd: f.cwd, force: false }),
    ).toBe("host");
    expect(
      await f.client.resolveDefaultModeId({
        config: f.config,
        env: { CLAUDE_CODE_USE_VERTEX: "true" },
      }),
    ).toBe("default");
    expect(recovered.defaultModeId).toBe("auto");
    expect(f.queryFactory).not.toHaveBeenCalled();
  });

  it("propagates cancellation from model discovery instead of presenting a partial catalog", async () => {
    const f = sandbox();
    const abort = new AbortController();
    const reason = new Error("cancelled refresh");
    f.discoverModels.mockImplementationOnce(async ({ signal }) => {
      expect(signal).toBe(abort.signal);
      abort.abort(reason);
      throw new Error("interrupted discovery");
    });
    const phases: string[] = [];
    await expect(
      f.client.fetchCatalog(
        { scope: "global", force: true },
        {
          signal: abort.signal,
          runActivity(name, operation) {
            phases.push(name);
            return operation();
          },
        },
      ),
    ).rejects.toBe(reason);
    expect(phases).toEqual(["version", "models"]);
  });
});

// An acknowledgement is fulfilled only when the SDK pump requests the next frame.
// This makes the tests independent of timers, polling and microtask counts.
function sdkBoundary() {
  const pending: Array<{ frame: SDKMessage; ack: () => void }> = [];
  let wake: (() => void) | undefined;
  const channel = { closed: false };
  async function* frames(): AsyncGenerator<SDKMessage, void> {
    while (!channel.closed) {
      const next = pending.shift();
      if (!next) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        continue;
      }
      try {
        yield next.frame;
      } finally {
        // A missing conversation closes the iterator instead of reading another frame.
        next.ack();
      }
    }
  }
  function push(frame: SDKMessage) {
    return new Promise<void>((ack) => {
      pending.push({ frame, ack });
      wake?.();
    });
  }
  async function unexpected(): Promise<never> {
    throw new Error("Unexpected SDK operation");
  }
  const close = vi.fn(() => {
    channel.closed = true;
    wake?.();
  });
  const flags = vi.fn<Query["applyFlagSettings"]>().mockResolvedValue(undefined);
  const stop = vi.fn<Query["stopTask"]>().mockResolvedValue(undefined);
  const commands = vi.fn<Query["supportedCommands"]>().mockResolvedValue([]);
  const rewind = vi.fn<Query["rewindFiles"]>();
  const initialize = vi.fn<Query["initializationResult"]>(unexpected);
  const query = Object.assign(frames(), {
    close,
    applyFlagSettings: flags,
    stopTask: stop,
    supportedCommands: commands,
    rewindFiles: rewind,
    interrupt: unexpected,
    setPermissionMode: unexpected,
    setMcpPermissionModeOverride: unexpected,
    setModel: unexpected,
    setMaxThinkingTokens: unexpected,
    initializationResult: initialize,
    reinitialize: unexpected,
    supportedModels: unexpected,
    supportedAgents: unexpected,
    mcpServerStatus: unexpected,
    getContextUsage: unexpected,
    usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: unexpected,
    readFile: unexpected,
    reloadPlugins: unexpected,
    reloadSkills: unexpected,
    accountInfo: unexpected,
    seedReadState: unexpected,
    reconnectMcpServer: unexpected,
    toggleMcpServer: unexpected,
    setMcpServers: unexpected,
    updateSettings: unexpected,
    reloadOutputStyles: unexpected,
    readMcpResource: unexpected,
    streamInput: unexpected,
    backgroundTasks: unexpected,
  }) satisfies Query;
  return { query, commands, flags, stop, rewind, initialize, close, push };
}

function init(cwd: string, id = sessionId): SDKMessage {
  return {
    type: "system",
    subtype: "init",
    uuid: firstUser,
    session_id: id,
    apiKeySource: "none",
    claude_code_version: version,
    cwd,
    model,
    tools: [],
    mcp_servers: [],
    permissionMode: "default",
    slash_commands: [],
    output_style: "default",
    skills: [],
    plugins: [],
  };
}
function observe(session: AgentSession) {
  const events: AgentStreamEvent[] = [];
  const unsubscribe = session.subscribe((event) => {
    events.push(event);
  });
  onTestFinished(unsubscribe);
  return events;
}
const roster = {
  type: "system",
  subtype: "background_tasks_changed",
  uuid: firstUser,
  session_id: sessionId,
  tasks: [
    { task_id: "watch", task_type: "local_bash", description: "  build watcher  " },
    { task_id: "sync", task_type: "remote", description: "sync" },
    { task_id: "child", task_type: "local_agent", description: "separate agent" },
  ],
} satisfies SDKMessage;

async function activeSession() {
  const f = sandbox();
  const sdk = sdkBoundary();
  f.queryFactory.mockReturnValue(sdk.query);
  const session = await f.create();
  const events = observe(session);
  if (!session.listCommands) throw new Error("Missing Claude commands");
  await session.listCommands();
  return { ...f, sdk, session, events };
}

describe("Claude runtime control plane", () => {
  it("recovers from malformed settings, merges flag precedence, and shares one launch for overlapping command lists", async () => {
    const f = sandbox();
    const sdk = sdkBoundary();
    f.queryFactory.mockReturnValue(sdk.query);
    const file = join(f.cwd, "cli.json");
    const session = await f.create({
      internal: true,
      providerOptions: {
        extraArgs: { settings: "cli.json", verbose: null },
        settings: { permissions: { deny: ["Read(local)"] } },
        fast_mode: true,
      },
    });
    if (!session.listCommands) throw new Error("Missing Claude commands");
    await expect(session.listCommands()).rejects.toThrow(
      `Failed to read Claude settings file ${file}`,
    );
    writeFileSync(file, "{bad");
    await expect(session.listCommands()).rejects.toThrow(`Claude ${file} is not valid JSON`);
    writeFileSync(file, "[]");
    await expect(session.listCommands()).rejects.toThrow(
      `Claude ${file} must contain a JSON object`,
    );
    expect(f.queryFactory).not.toHaveBeenCalled();
    writeFileSync(
      file,
      JSON.stringify({
        language: "en",
        permissions: { allow: ["Read"] },
        fastMode: false,
        disableAllHooks: false,
      }),
    );
    sdk.commands.mockResolvedValue([
      { name: "review", argumentHint: "file", description: "inspect" },
      { name: "__private", argumentHint: "", description: "internal" },
      { name: "compact", argumentHint: "topic", description: "summarize" },
      { name: "review", argumentHint: "", description: "duplicate" },
    ]);
    const expected = [
      { name: "compact", kind: "command", argumentHint: "topic", description: "summarize" },
      { name: "review", kind: "skill", argumentHint: "file", description: "inspect" },
      {
        name: "rewind",
        argumentHint: "[user_message_uuid]",
        description: "Rewind tracked files to a previous user message",
      },
    ];
    await expect(Promise.all([session.listCommands(), session.listCommands()])).resolves.toEqual([
      expected,
      expected,
    ]);
    expect(f.queryFactory).toHaveBeenCalledTimes(1);
    const { options } = f.queryFactory.mock.calls[0][0];
    expect(options.settings).toMatchObject({
      language: "en",
      permissions: { deny: ["Read(local)"] },
      fastMode: true,
      disableAllHooks: true,
    });
    expect(options.extraArgs).not.toHaveProperty("settings");
    expect(options.extraArgs).toMatchObject({ verbose: null, "replay-user-messages": null });
    expect(sdk.flags.mock.calls).toEqual([[{ fastMode: true }]]);
    await session.close();
    expect(sdk.close).toHaveBeenCalledTimes(1);
    await expect(session.listCommands()).rejects.toThrow("Claude session is closed");
  });

  it("retries rejected live settings without committing them and changes effort without restarting background work", async () => {
    const f = sandbox();
    const sdk = sdkBoundary();
    f.queryFactory.mockReturnValue(sdk.query);
    const session = await f.create({ thinkingOptionId: "medium" });
    if (!session.listCommands || !session.applyOptions || !session.setThinkingOption)
      throw new Error("Missing Claude live controls");
    await session.listCommands();
    await sdk.push(roster);
    const denied = new Error("flag rejected");
    sdk.flags.mockRejectedValueOnce(denied);
    await expect(session.applyOptions({ fast_mode: true, ultracode: true })).rejects.toBe(denied);
    await session.applyOptions({ fast_mode: true, ultracode: true });
    await session.applyOptions({ fast_mode: true, ultracode: true });
    await expect(session.applyOptions({ ultracode: null })).rejects.toThrow(
      "Close the agent to reset Ultracode",
    );
    await expect(session.setThinkingOption("impossible")).rejects.toThrow(
      "Unknown thinking option: impossible",
    );
    await session.setThinkingOption("high");
    await session.listCommands();
    expect(sdk.flags.mock.calls).toEqual([
      [{ fastMode: false }],
      [{ fastMode: true, ultracode: true }],
      [{ fastMode: true, ultracode: true }],
      [{ effortLevel: "high", ultracode: true }],
    ]);
    expect(f.queryFactory).toHaveBeenCalledTimes(1);
    expect(sdk.close).not.toHaveBeenCalled();
    expect(await session.canStopRuntime?.()).toBe(false);
  });

  it("maps compaction and notifications in an autonomous turn, then switches native session on the next init", async () => {
    const { sdk, cwd, session, events } = await activeSession();
    await sdk.push(init(cwd));
    const status = {
      type: "system",
      subtype: "status",
      status: "compacting",
      session_id: sessionId,
      uuid: secondUser,
    } satisfies SDKMessage;
    await sdk.push(status);
    await sdk.push({ ...status, uuid: thirdUser });
    await sdk.push({
      type: "system",
      subtype: "compact_boundary",
      compact_metadata: { trigger: "manual", pre_tokens: 8600, post_tokens: 640 },
      session_id: sessionId,
      uuid: firstReply,
    });
    await sdk.push({
      type: "system",
      subtype: "notification",
      key: "stop-hook-error",
      text: "check failed · ctrl+o to see",
      priority: "high",
      session_id: sessionId,
      uuid: secondUser,
    });
    await sdk.push({
      type: "system",
      subtype: "notification",
      key: "note",
      text: "local notice",
      priority: "low",
      session_id: sessionId,
      uuid: thirdUser,
    });
    await sdk.push({
      type: "system",
      subtype: "session_state_changed",
      state: "idle",
      session_id: sessionId,
      uuid: firstUser,
    });
    expect(items(events)).toEqual([
      { type: "compaction", status: "loading" },
      { type: "compaction", status: "completed", trigger: "manual", preTokens: 8600 },
      { type: "notification", level: "warning", message: "check failed" },
      { type: "notification", level: "info", message: "local notice" },
    ]);
    expect(events.filter((event) => event.type === "usage_updated")).toMatchObject([
      { usage: { contextWindowUsedTokens: 640, contextWindowMaxTokens: 1000000 } },
    ]);
    expect(await session.canStopRuntime?.()).toBe(true);
    expect(session.describePersistence()?.nativeHandle).toBe(sessionId);
    await sdk.push(init(cwd, secondId));
    await sdk.push({
      type: "system",
      subtype: "session_state_changed",
      state: "idle",
      session_id: secondId,
      uuid: secondUser,
    });
    expect(
      events.filter((event) => event.type === "thread_started").map((event) => event.sessionId),
    ).toEqual([sessionId, secondId]);
    expect(
      events.filter((event) => event.type === "turn_completed").map((event) => event.turnId),
    ).toEqual(events.filter((event) => event.type === "turn_started").map((event) => event.turnId));
    expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(2);
    expect(items(events).at(-1)).toEqual({
      type: "assistant_message",
      text: `Claude switched to a new session: ${sessionId} -> ${secondId}`,
    });
    expect(session.describePersistence()).toMatchObject({
      sessionId: secondId,
      nativeHandle: secondId,
    });
  });

  it("deduplicates the roster, waits for stop acknowledgement and keeps the runtime until notification delivery", async () => {
    const { sdk, session, events, cwd } = await activeSession();
    if (!session.stopBackgroundWork) throw new Error("Missing background stop");
    await sdk.push(roster);
    await sdk.push({ ...roster, uuid: firstReply });
    expect(
      events.filter((event) => event.type === "background_work").map((event) => event.items),
    ).toEqual([
      null,
      [
        { id: "watch", kind: "shell", description: "build watcher", canStop: true },
        { id: "sync", kind: "other", description: "sync", canStop: false },
      ],
    ]);
    await expect(session.stopBackgroundWork("sync")).rejects.toThrow(
      "Background work is no longer available",
    );
    const stopping = session.stopBackgroundWork("watch");
    await expect(session.stopBackgroundWork("watch")).rejects.toThrow("Stop is already pending");
    expect(sdk.stop).toHaveBeenCalledExactlyOnceWith("watch");
    await sdk.push({ ...roster, tasks: [], uuid: secondUser });
    expect(session.hasPendingWakeup?.()).toBe(true);
    expect(await session.canStopRuntime?.()).toBe(false);
    await sdk.push({
      type: "system",
      subtype: "task_notification",
      task_id: "watch",
      status: "stopped",
      output_file: join(cwd, "watch.output"),
      summary: "watcher stopped",
      uuid: thirdUser,
      session_id: sessionId,
    });
    await expect(stopping).resolves.toBeUndefined();
    expect(events.findLast((event) => event.type === "background_work")).toMatchObject({
      items: [],
    });
    await expect(session.stopBackgroundWork("watch")).rejects.toThrow(
      "Background work is no longer available",
    );
  });

  it("clears timed-out background stops, retries, and fails pending requests when replacing the query", async () => {
    const { sdk, session, queryFactory } = await activeSession();
    await sdk.push(roster);
    if (!session.stopBackgroundWork) throw new Error("Missing background stop");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const timeout = expect(session.stopBackgroundWork("watch")).rejects.toThrow(
      "Background work stop: timeout",
    );
    await vi.advanceTimersByTimeAsync(15000);
    await timeout;
    const pending = expect(session.stopBackgroundWork("watch")).rejects.toThrow(
      "Background work stop: connection lost",
    );
    if (!session.setThinkingOption || !session.listCommands)
      throw new Error("Missing query controls");
    const replacement = sdkBoundary();
    queryFactory.mockReturnValueOnce(replacement.query);
    await session.setThinkingOption("high");
    await session.listCommands();
    await pending;
    expect(replacement.commands).toHaveBeenCalledTimes(1);
    expect(sdk.stop.mock.calls).toEqual([["watch"], ["watch"]]);
    expect(sdk.close).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

function tokenUsage(outputTokens = 7): NonNullableUsage {
  return {
    input_tokens: 12,
    output_tokens: outputTokens,
    cache_creation_input_tokens: 3,
    cache_read_input_tokens: 5,
    cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 3 },
    inference_geo: "local",
    iterations: [],
    output_tokens_details: { thinking_tokens: 0 },
    server_tool_use: { web_fetch_requests: 0, web_search_requests: 0 },
    service_tier: "standard",
    speed: "standard",
  };
}
function assistantFrame(
  id: string,
  content: SDKAssistantMessage["message"]["content"],
): SDKAssistantMessage {
  return {
    type: "assistant",
    uuid: firstReply,
    session_id: sessionId,
    parent_tool_use_id: null,
    message: {
      id,
      type: "message",
      role: "assistant",
      content,
      model,
      container: null,
      context_management: null,
      diagnostics: null,
      stop_reason: "end_turn",
      stop_sequence: null,
      stop_details: null,
      usage: tokenUsage(),
    },
  };
}
function streamFrame(event: SDKPartialAssistantMessage["event"]): SDKPartialAssistantMessage {
  return {
    type: "stream_event",
    event,
    parent_tool_use_id: null,
    uuid: secondUser,
    session_id: sessionId,
  };
}
function result(text: string, outputTokens = 7): SDKResultSuccess {
  return {
    type: "result",
    subtype: "success",
    result: text,
    is_error: false,
    num_turns: 1,
    stop_reason: "end_turn",
    duration_ms: 100,
    duration_api_ms: 42,
    total_cost_usd: 0.025,
    usage: tokenUsage(outputTokens),
    modelUsage: {},
    permission_denials: [],
    uuid: thirdUser,
    session_id: sessionId,
  };
}
function nativeInput(f: ReturnType<typeof sandbox>) {
  const { prompt } = f.queryFactory.mock.calls[0][0];
  if (typeof prompt === "string") throw new Error("Expected a streaming prompt");
  const input = prompt[Symbol.asyncIterator]();
  return async () => {
    const entry = await input.next();
    if (entry.done) throw new Error("Unexpected end of input");
    const sent: SDKUserMessage = entry.value;
    if (!sent.uuid) throw new Error("Submitted message has no UUID");
    return { ...sent, uuid: sent.uuid };
  };
}

describe("resuming Claude conversations and steering live turns", () => {
  it("continues the native conversation, submits an attached slash command last and supersedes a pending tool only for an accepted steer", async () => {
    const f = sandbox();
    f.write(sessionId, [
      message("user", firstUser, "prior prompt"),
      message("assistant", firstReply, "prior answer"),
    ]);
    const sdk = sdkBoundary();
    f.queryFactory.mockReturnValue(sdk.query);
    const session = await f.resume();
    if (!session.steerActiveTurn) throw new Error("Missing Claude steer");
    expect(items(await history(session)).map((row) => row.type)).toEqual([
      "user_message",
      "assistant_message",
    ]);
    const events = observe(session);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { turnId } = await session.startTurn(
      [
        { type: "text", text: "/review change" },
        { type: "image", mimeType: "image/png", data: "AA==" },
        { type: "image", mimeType: "application/octet-stream", data: "ignored" },
      ],
      { clientMessageId: "local-1" },
    );
    const read = nativeInput(f);
    const first = await read();
    expect(first.session_id).toBe(sessionId);
    expect(first.message.content).toEqual([
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AA==" } },
      { type: "text", text: "/review change" },
    ]);
    const { options } = f.queryFactory.mock.calls[0][0];
    expect(options).toMatchObject({
      resume: sessionId,
      systemPrompt: { snapshot: false },
      enableFileCheckpointing: true,
    });
    await vi.advanceTimersByTimeAsync(0);
    const replay: SDKUserMessageReplay = {
      type: "user",
      message: first.message,
      uuid: first.uuid,
      parent_tool_use_id: null,
      isReplay: true,
      session_id: sessionId,
    };
    await sdk.push(replay);
    expect(items(events)).toEqual([
      {
        type: "user_message",
        text: "/review change",
        messageId: first.uuid,
        clientMessageId: "local-1",
      },
    ]);
    if (!options.canUseTool) throw new Error("Missing permission bridge");
    const approval = options.canUseTool(
      "Read",
      { file_path: join(f.cwd, "a.txt") },
      { signal: new AbortController().signal, toolUseID: "read-1", requestId: "ask-1" },
    );
    const [pending] = session.getPendingPermissions();
    expect(pending).toMatchObject({
      kind: "tool",
      name: "Read",
      metadata: { toolUseId: "read-1" },
    });
    await expect(
      session.steerActiveTurn("/compact", {
        expectedTurnId: turnId,
        clearPendingPermissions: true,
      }),
    ).resolves.toEqual({ status: "unavailable" });
    await expect(
      session.steerActiveTurn("stale", { expectedTurnId: "wrong", clearPendingPermissions: true }),
    ).resolves.toEqual({ status: "unavailable" });
    expect(session.getPendingPermissions()).toEqual([pending]);
    const steer = await session.steerActiveTurn("review the summary instead", {
      expectedTurnId: turnId,
      clearPendingPermissions: true,
    });
    const next = await read();
    expect(steer).toEqual({ status: "accepted", providerMessageId: next.uuid });
    expect(next).toMatchObject({
      priority: "next",
      session_id: sessionId,
      message: { role: "user", content: [{ type: "text", text: "review the summary instead" }] },
    });
    expect(next.uuid).not.toBe(first.uuid);
    const reason = "The user answered with a message instead of approving. Their message follows.";
    await expect(approval).resolves.toEqual({ behavior: "deny", message: reason });
    expect(items(events).at(-1)).toMatchObject({
      type: "tool_call",
      callId: "read-1",
      status: "failed",
      error: { message: reason },
    });
    expect(session.getPendingPermissions()).toEqual([]);
    expect(session.hasPendingWakeup?.()).toBe(true);
    await sdk.push(result("review complete"));
    expect(events.findLast((event) => event.type === "turn_completed")).toMatchObject({ turnId });
    await expect(session.steerActiveTurn("late", { expectedTurnId: turnId })).resolves.toEqual({
      status: "unavailable",
    });
    expect(session.describePersistence()?.metadata?.claudePromptSnapshot).toEqual({
      sessionId,
      detached: true,
    });
    expect(await history(session)).toEqual([]);
  });

  it("keeps invalid answers pending and sends the corrected multi-question input without UI flags", async () => {
    const { session, queryFactory, events } = await activeSession();
    const ask = queryFactory.mock.calls[0][0].options.canUseTool;
    if (!ask) throw new Error("Missing question callback");
    const questions = [
      {
        header: "Format",
        question: "Which format?",
        multiSelect: false,
        options: [
          { label: "JSON", description: "structured" },
          { label: "Text", description: "plain" },
        ],
      },
      { header: "Path", question: "Where to save?", multiSelect: false, options: [] },
    ];
    const answer = ask(
      "AskUserQuestion",
      { questions },
      { toolUseID: "question-1", requestId: "ask", signal: new AbortController().signal },
    );
    const [pending] = session.getPendingPermissions();
    expect(pending).toMatchObject({
      kind: "question",
      title: "Which format?",
      description: "JSON / Text",
      input: { questions: questions.map((question) => ({ ...question, allowOther: true })) },
    });
    await expect(
      session.respondToPermission(pending.id, {
        behavior: "allow",
        updatedInput: { answers: { Other: "not an answer" } },
      }),
    ).rejects.toMatchObject({ code: "question_answer_required", requestId: pending.id });
    expect(session.getPendingPermissions()).toEqual([pending]);
    const updatedInput = {
      answers: { Format: "Text", "Which format?": "JSON", Path: "notes", Unknown: "ignored" },
    };
    await session.respondToPermission(pending.id, { behavior: "allow", updatedInput });
    expect(await answer).toEqual({
      behavior: "allow",
      updatedInput: { questions, answers: { "Which format?": "JSON", "Where to save?": "notes" } },
    });
    expect(session.getPendingPermissions()).toEqual([]);
    await expect(session.respondToPermission(pending.id, { behavior: "deny" })).rejects.toThrow(
      `No pending permission request with id '${pending.id}'`,
    );
    expect(events.filter((event) => event.type === "permission_resolved")).toMatchObject([
      { requestId: pending.id, resolution: { behavior: "allow", updatedInput } },
    ]);
  });

  it("keeps a prompt receipt across matching resumes and detaches it permanently when a plugin append changes", async () => {
    const f = sandbox();
    const first = sdkBoundary();
    f.queryFactory.mockReturnValueOnce(first.query);
    const config = { systemPrompt: "base instructions", pluginAppendSystemPrompt: ["plugin one"] };
    const fresh = await f.create(config);
    if (!fresh.listCommands) throw new Error("Missing Claude commands");
    await fresh.listCommands();
    await first.push(init(f.cwd));
    await first.push(result("done"));
    let handle = fresh.describePersistence();
    if (!handle) throw new Error("A started session must be resumable");
    expect(handle.metadata).not.toHaveProperty("pluginAppendSystemPrompt");
    const receipt = handle.metadata?.claudePromptSnapshot;
    expect(receipt).toEqual({ sessionId, appendHash: expect.stringMatching(/^[a-f0-9]{64}$/) });
    await fresh.close();
    const launches = [];
    for (const append of ["plugin one", "plugin two", "plugin one"]) {
      const sdk = sdkBoundary();
      f.queryFactory.mockReturnValueOnce(sdk.query);
      const resumed = await f.client.resumeSession(handle, {
        ...config,
        pluginAppendSystemPrompt: [append],
      });
      try {
        if (!resumed.listCommands) throw new Error("Missing Claude commands");
        await resumed.listCommands();
        const launch = f.queryFactory.mock.calls.at(-1)?.[0].options;
        const next = resumed.describePersistence();
        if (!next) throw new Error("Missing receipt after resume");
        launches.push({
          resume: launch?.resume,
          prompt: launch?.systemPrompt,
          receipt: next.metadata?.claudePromptSnapshot,
        });
        handle = next;
      } finally {
        await resumed.close();
      }
    }
    const preset = {
      type: "preset",
      preset: "claude_code",
      append: "base instructions\n\nplugin one",
    };
    expect(launches).toEqual([
      { resume: sessionId, prompt: preset, receipt },
      {
        resume: sessionId,
        prompt: { ...preset, append: "base instructions\n\nplugin two", snapshot: false },
        receipt: { sessionId, detached: true },
      },
      {
        resume: sessionId,
        prompt: { ...preset, snapshot: false },
        receipt: { sessionId, detached: true },
      },
    ]);
  });
});

describe("file and conversation rewind through the public session", () => {
  it("falls back from a failed and a missing checkpoint to an older usable checkpoint on fresh SDK queries", async () => {
    const f = sandbox();
    f.write(sessionId, [
      message("user", firstUser, "first"),
      message("user", secondUser, "second"),
      message("user", thirdUser, "third"),
    ]);
    const newest = sdkBoundary();
    const middle = sdkBoundary();
    const oldest = sdkBoundary();
    newest.rewind.mockRejectedValueOnce(new Error("checkpoint transport closed"));
    middle.rewind.mockResolvedValueOnce({ canRewind: false, error: "checkpoint expired" });
    oldest.rewind.mockResolvedValueOnce({
      canRewind: true,
      filesChanged: ["a", "b"],
      insertions: 4,
      deletions: 3,
    });
    f.queryFactory
      .mockReturnValueOnce(newest.query)
      .mockReturnValueOnce(middle.query)
      .mockReturnValueOnce(oldest.query);
    const session = await f.resume();
    const invalid = await collectSessionTurnEvents(session, "/rewind not-a-uuid");
    expect(invalid.at(-1)).toMatchObject({
      type: "turn_failed",
      error: "Invalid message UUID. Usage: /rewind <user_message_uuid> or /rewind",
    });
    expect(f.queryFactory).not.toHaveBeenCalled();
    const completed = await collectSessionTurnEvents(session, "/rewind");
    expect([newest, middle, oldest].map((sdk) => sdk.rewind.mock.calls)).toEqual(
      [thirdUser, secondUser, firstUser].map((id) => [[id, { dryRun: false }]]),
    );
    expect(items(completed)).toEqual([
      {
        type: "assistant_message",
        text: `Rewound tracked files to message ${firstUser} (2 files, 4 insertions, 3 deletions).`,
      },
    ]);
    const started = completed.find((event) => event.type === "turn_started");
    if (!started?.turnId) throw new Error("Rewind did not start a turn");
    expect(completed.at(-1)).toMatchObject({ type: "turn_completed", turnId: started.turnId });
    expect(f.queryFactory.mock.calls.map(([input]) => input.options.resume)).toEqual([
      sessionId,
      sessionId,
      sessionId,
    ]);
    expect([
      newest.close.mock.calls.length,
      middle.close.mock.calls.length,
      oldest.close.mock.calls.length,
    ]).toEqual([1, 1, 0]);
    expect(f.forkSession).not.toHaveBeenCalled();
    expect(session.describePersistence()?.sessionId).toBe(sessionId);
  });

  it("refuses to fork on file failure and rewinds the first prompt into a fresh native binding on retry", async () => {
    const f = sandbox();
    f.write(sessionId, [
      message("user", firstUser, "reset this"),
      message("assistant", firstReply, "old answer"),
    ]);
    const sdk = sdkBoundary();
    const next = sdkBoundary();
    sdk.rewind
      .mockResolvedValueOnce({ canRewind: false, error: "missing backup" })
      .mockResolvedValueOnce({ canRewind: true });
    f.queryFactory.mockReturnValueOnce(sdk.query).mockReturnValueOnce(next.query);
    const session = await f.resume();
    if (!session.revertBoth || !session.listCommands) throw new Error("Missing Claude rewind");
    await expect(session.revertBoth({ messageId: firstUser })).rejects.toMatchObject({
      name: "RewindNotAppliedError",
      message: "missing backup",
    });
    expect(session.describePersistence()?.sessionId).toBe(sessionId);
    await expect(session.revertBoth({ messageId: firstUser })).resolves.toEqual({
      kind: "after",
      retainedMessageId: null,
    });
    expect(sdk.rewind.mock.calls).toEqual([
      [firstUser, { dryRun: false }],
      [firstUser, { dryRun: false }],
    ]);
    expect(f.forkSession).not.toHaveBeenCalled();
    const fresh = session.describePersistence();
    if (!fresh) throw new Error("Missing fresh session id");
    expect(fresh.sessionId).toMatch(/^[\da-f-]{36}$/);
    expect(fresh.sessionId).not.toBe(sessionId);
    expect(await history(session)).toEqual([]);
    await session.listCommands();
    expect(sdk.close).toHaveBeenCalledTimes(1);
    const launch = f.queryFactory.mock.calls[1][0].options;
    expect(launch.sessionId).toBe(fresh.sessionId);
    expect(launch.resume).toBeUndefined();
    expect(session.describePersistence()?.metadata?.claudePromptSnapshot).toMatchObject({
      sessionId: fresh.sessionId,
      appendHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
  });

  it("uses the stored queue attachment parent to cut at a steered message rather than the prior turn", async () => {
    const f = sandbox();
    const path = f.write(sessionId, [
      message("user", firstUser, "start"),
      message("assistant", firstReply, "progress"),
      {
        type: "attachment",
        uuid: "queue",
        parentUuid: firstReply,
        attachment: {
          type: "queued_command",
          source_uuid: secondUser,
          prompt: "steered instruction",
        },
      },
    ]);
    const session = await f.resume();
    if (!session.revertConversation) throw new Error("Missing Claude rewind");
    await expect(session.revertConversation({ messageId: secondUser })).resolves.toEqual({
      kind: "at_target",
    });
    expect(f.forkSession).toHaveBeenCalledExactlyOnceWith(sessionId, {
      upToMessageId: firstReply,
      transcriptPath: path,
    });
    expect(session.describePersistence()?.nativeHandle).toBe(secondId);
  });
});

describe("streamed messages, context accounting and tools", () => {
  it("assembles incremental output once, holds thinking for the snapshot and accounts for cumulative usage corrections", async () => {
    const f = await activeSession();
    const read = nativeInput(f);
    const run = f.session.run("review this");
    const submitted = await read();
    expect(submitted.message.content).toEqual([{ type: "text", text: "review this" }]);
    await f.sdk.push(init(f.cwd));
    const snapshot = assistantFrame("msg-stream", [
      { type: "thinking", thinking: "final rationale", signature: "fixture" },
      { type: "text", text: "complete", citations: [] },
    ]);
    await f.sdk.push(
      streamFrame({
        type: "message_start",
        message: { ...snapshot.message, content: [], stop_reason: null },
      }),
    );
    await f.sdk.push(
      streamFrame({
        type: "content_block_start",
        index: 0,
        content_block: { type: "thinking", thinking: "", signature: "" },
      }),
    );
    await f.sdk.push(
      streamFrame({
        type: "content_block_delta",
        index: 0,
        delta: { type: "thinking_delta", thinking: "not final", estimated_tokens: null },
      }),
    );
    await f.sdk.push(streamFrame({ type: "content_block_stop", index: 0 }));
    await f.sdk.push(
      streamFrame({
        type: "content_block_start",
        index: 1,
        content_block: { type: "text", text: "co", citations: [] },
      }),
    );
    await f.sdk.push(
      streamFrame({
        type: "content_block_delta",
        index: 1,
        delta: { type: "text_delta", text: "mp" },
      }),
    );
    await f.sdk.push(streamFrame({ type: "content_block_stop", index: 1 }));
    const streamed = [
      { type: "assistant_message", text: "co", messageId: "msg-stream" },
      { type: "assistant_message", text: "mp", messageId: "msg-stream" },
    ];
    expect(items(f.events).filter((item) => item.type !== "user_message")).toEqual(streamed);
    await f.sdk.push(snapshot);
    await f.sdk.push(snapshot);
    await f.sdk.push(
      streamFrame({
        type: "message_delta",
        context_management: null,
        delta: {
          container: null,
          stop_details: null,
          stop_reason: "end_turn",
          stop_sequence: null,
        },
        usage: {
          input_tokens: 18,
          cache_creation_input_tokens: null,
          cache_read_input_tokens: 8,
          output_tokens: 7,
          iterations: null,
          output_tokens_details: null,
          server_tool_use: null,
        },
      }),
    );
    await f.sdk.push(streamFrame({ type: "message_stop" }));
    await f.sdk.push(snapshot);
    await f.sdk.push(result("complete"));
    const response = await run;
    expect(response).toMatchObject({
      sessionId,
      finalText: "complete",
      usage: {
        inputTokens: 12,
        cachedInputTokens: 5,
        outputTokens: 7,
        totalCostUsd: 0.025,
        contextWindowUsedTokens: 36,
        contextWindowMaxTokens: 1000000,
      },
    });
    expect(response.timeline.filter((item) => item.type !== "user_message")).toEqual([
      ...streamed,
      { type: "reasoning", text: "final rationale" },
      { type: "assistant_message", text: "lete", messageId: "msg-stream" },
    ]);
    expect(
      f.events
        .filter((event) => event.type === "usage_updated")
        .map((event) => event.usage.contextWindowUsedTokens),
    ).toEqual([20, 36]);
  });

  it("updates a tool card from partial JSON, discards a late delta, and cancels only unfinished tools on close", async () => {
    const { sdk, session, events, cwd } = await activeSession();
    await sdk.push(init(cwd));
    await sdk.push(
      streamFrame({
        type: "content_block_start",
        index: 2,
        content_block: { type: "tool_use", id: "lookup", name: "mcp__docs__lookup", input: {} },
      }),
    );
    const delta = (partial_json: string) =>
      streamFrame({
        type: "content_block_delta",
        index: 2,
        delta: { type: "input_json_delta", partial_json },
      });
    await sdk.push(delta('{"query":"rea'));
    expect(items(events).filter((row) => row.type === "tool_call")).toMatchObject([
      { callId: "lookup", detail: { input: {} } },
    ]);
    await sdk.push(delta('d","limit":'));
    await sdk.push(delta("2}"));
    await sdk.push(delta(" "));
    await sdk.push(streamFrame({ type: "content_block_stop", index: 2 }));
    await sdk.push(delta('{"query":"late"}'));
    await sdk.push({
      type: "user",
      uuid: firstUser,
      session_id: sessionId,
      parent_tool_use_id: null,
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "lookup",
            content: [
              { type: "text", text: '{"rows":' },
              { type: "text", text: "[1,2]}" },
            ],
          },
        ],
      },
    });
    await sdk.push(
      streamFrame({
        type: "content_block_start",
        index: 2,
        content_block: {
          type: "tool_use",
          id: "unfinished",
          name: "Read",
          input: { file_path: join(cwd, "local.txt") },
        },
      }),
    );
    await session.close();
    const calls = items(events).filter((row) => row.type === "tool_call");
    const lookup = calls.filter((row) => row.callId === "lookup");
    expect(lookup.map((row) => [row.status, row.detail])).toEqual([
      ["running", { type: "unknown", input: {}, output: null }],
      ["running", { type: "unknown", input: { query: "read" }, output: null }],
      ["running", { type: "unknown", input: { query: "read", limit: 2 }, output: null }],
      [
        "completed",
        {
          type: "unknown",
          input: { query: "read", limit: 2 },
          output: { output: { rows: [1, 2] } },
        },
      ],
    ]);
    expect(lookup.at(-1)).toMatchObject({ mcp: { server: "docs", tool: "lookup" }, error: null });
    expect(calls.filter((row) => row.callId === "unfinished").map((row) => row.status)).toEqual([
      "running",
      "canceled",
    ]);
    expect(sdk.close).toHaveBeenCalledTimes(1);
  });

  it("keeps a rate-limit diagnostic out of the answer, clears it on recovery and surfaces zero-token command output", async () => {
    const { session, events, sdk, cwd } = await activeSession();
    const first = await session.startTurn("one");
    await sdk.push(init(cwd));
    await sdk.push({
      type: "rate_limit_event",
      session_id: sessionId,
      uuid: firstReply,
      rate_limit_info: {
        status: "rejected",
        rateLimitType: "five_hour",
        utilization: 1,
        resetsAt: 1795725600,
      },
    });
    const limitReply: SDKAssistantMessage = {
      ...assistantFrame("limit", [{ type: "text", text: "limit reached", citations: [] }]),
      error: "rate_limit",
    };
    await sdk.push(limitReply);
    expect(items(events).filter((row) => row.type === "assistant_message")).toEqual([]);
    await sdk.push({ ...result("", 0), is_error: true });
    expect(events.find((event) => event.type === "turn_failed")).toMatchObject({
      turnId: first.turnId,
      error: "limit reached",
      code: "rate_limit",
    });
    expect(events.find((event) => event.type === "usage_observed")).toMatchObject({
      provider: "claude",
      sourceId: "claude",
      windows: [
        {
          id: "five_hour",
          usedPct: 100,
          remainingPct: 0,
          durationSeconds: 18000,
          resetsAt: "2026-11-26T20:40:00.000Z",
        },
      ],
    });
    const recovery = await session.startTurn("/usage");
    await sdk.push(result("  quota available  ", 0));
    expect(events.find((event) => event.type === "turn_completed")).toMatchObject({
      turnId: recovery.turnId,
      usage: { outputTokens: 0 },
    });
    expect(items(events).filter((row) => row.type === "assistant_message")).toEqual([
      { type: "assistant_message", messageId: thirdUser, text: "quota available" },
    ]);
    const third = await session.startTurn("follow up");
    await sdk.push(
      assistantFrame("recovered", [{ type: "text", text: "visible once", citations: [] }]),
    );
    await sdk.push(result("visible once", 0));
    expect(events.findLast((event) => event.type === "turn_completed")).toMatchObject({
      turnId: third.turnId,
    });
    expect(
      items(events)
        .filter((row) => row.type === "assistant_message")
        .map((row) => row.text),
    ).toEqual(["quota available", "visible once"]);
  });

  it("reports the missing resume id with the isolated config path and removes duplicate stderr from the diagnostic", async () => {
    const f = sandbox();
    const sdk = sdkBoundary();
    f.queryFactory.mockReturnValueOnce(sdk.query);
    f.write(sessionId, [message("user", firstUser, "old conversation")]);
    const session = await f.resume();
    const events = observe(session);
    const { turnId } = await session.startTurn("continue");
    const missing = `No conversation found with session ID: ${sessionId}`;
    const stderr = f.queryFactory.mock.calls[0][0].options.stderr;
    if (!stderr) throw new Error("Missing stderr sink");
    stderr(`  ${missing}\n  `);
    stderr("transcript was moved");
    await sdk.push({
      type: "result",
      subtype: "error_during_execution",
      duration_ms: 1,
      duration_api_ms: 0,
      is_error: true,
      num_turns: 0,
      stop_reason: null,
      total_cost_usd: 0,
      usage: tokenUsage(0),
      modelUsage: {},
      permission_denials: [],
      errors: [missing],
      uuid: thirdUser,
      session_id: sessionId,
    });
    expect(events.filter((event) => event.type === "turn_failed")).toMatchObject([
      {
        turnId,
        error: `${missing} (Claude config dir: ${f.configDir})`,
        diagnostic: "transcript was moved",
      },
    ]);
    // The error is published before the SDK iterator returns. The pump clears
    // pending history in the continuation of that return, not inside the event callback.
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    expect(await history(session)).toEqual([]);
    expect(f.queryFactory).toHaveBeenCalledTimes(1);
  });
});

describe("durable task state and offline fallback", () => {
  it("reconstructs patch provenance and deterministic structured tool output without touching the recorded files", async () => {
    const f = sandbox();
    const patch = [
      "*** Begin Patch",
      `*** Add File: ${join(f.cwd, "a")}`,
      `*** Update File: ${join(f.cwd, "b")}`,
      `*** Delete File: ${join(f.cwd, "c")}`,
      `*** Update File: ${join(f.cwd, "b")}`,
      "*** End Patch",
    ].join("\n");
    const files = [join(f.cwd, "local"), "relative", null, ""];
    f.write(sessionId, [
      message("assistant", firstReply, [
        { type: "tool_use", name: "Batch", id: "batch", input: { patch } },
        { type: "tool_use", name: "MapFiles", id: "map", input: { files } },
      ]),
      message("user", secondUser, [
        {
          type: "tool_result",
          tool_use_id: "batch",
          content: { summary: { changed: true }, paths: ["a", "c"], count: 3 },
        },
        { type: "tool_result", tool_use_id: "map", content: "updated" },
      ]),
    ]);
    const tools = items(await history(await f.resume())).filter(
      (item) => item.type === "tool_call" && item.status === "completed",
    );
    expect(tools).toMatchObject([
      {
        callId: "batch",
        detail: {
          type: "unknown",
          input: { patch },
          output: {
            files: [
              { path: "a", kind: "add" },
              { path: "b", kind: "update" },
              { path: "c", kind: "delete" },
            ],
            output: { count: 3, paths: ["a", "c"], summary: { changed: true } },
          },
        },
      },
      {
        callId: "map",
        detail: {
          type: "unknown",
          input: { files },
          output: {
            files: [
              { path: "local", kind: "update" },
              { path: "relative", kind: "update" },
            ],
            output: "updated",
          },
        },
      },
    ]);
    expect(f.queryFactory).not.toHaveBeenCalled();
  });

  it("updates persisted tasks in place from a live continuation and ignores stale duplicate tool results", async () => {
    const f = sandbox();
    const sdk = sdkBoundary();
    f.queryFactory.mockReturnValueOnce(sdk.query);
    const created = message("user", firstUser, [
      { type: "tool_result", tool_use_id: "create", content: "created" },
    ]);
    f.write(sessionId, [
      message("assistant", firstReply, [
        {
          type: "tool_use",
          name: "TaskCreate",
          id: "create",
          input: { subject: "Verify notes", activeForm: "Verifying" },
        },
      ]),
      { ...created, toolUseResult: { task: { id: "8", subject: "Verify notes" } } },
    ]);
    const session = await f.resume();
    const task = { id: "8", text: "Verify notes", activeForm: "Verifying" };
    expect(items(await history(session)).filter((row) => row.type === "todo")).toEqual([
      { type: "todo", items: [{ ...task, status: "pending", completed: false }] },
    ]);
    const events = observe(session);
    await session.startTurn("finish the existing task");
    await sdk.push(
      assistantFrame("update", [
        {
          type: "tool_use",
          name: "TaskUpdate",
          id: "update",
          input: { taskId: "8", status: "completed" },
        },
      ]),
    );
    const updated = {
      type: "user",
      session_id: sessionId,
      uuid: secondUser,
      parent_tool_use_id: null,
      tool_use_result: { success: true },
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "update", content: "saved" }],
      },
    } satisfies SDKUserMessage;
    await sdk.push(updated);
    await sdk.push(updated);
    await sdk.push(result("done"));
    expect(items(events).filter((row) => row.type === "todo")).toEqual([
      { type: "todo", items: [{ ...task, status: "completed", completed: true }] },
    ]);
    expect(
      items(events).filter((row) => row.type === "tool_call" && row.callId === "update"),
    ).toMatchObject([{ status: "running" }, { status: "completed" }]);
    expect(await history(session)).toEqual([]);
  });

  it("routes background child progress, reply and terminal state to the child without leaking unrelated output into the parent", async () => {
    const { sdk, session, cwd, events } = await activeSession();
    await sdk.push(init(cwd));
    await sdk.push({
      type: "system",
      subtype: "task_started",
      task_type: "local_agent",
      task_id: "bg-child",
      tool_use_id: "child-tool",
      description: "Check the changelog",
      prompt: "Check release notes",
      subagent_type: "general-purpose",
      is_backgrounded: true,
      uuid: firstUser,
      session_id: sessionId,
    });
    await sdk.push(result("delegated"));
    await sdk.push({
      type: "system",
      subtype: "task_progress",
      task_id: "bg-child",
      description: "reading",
      usage: { total_tokens: 156, tool_uses: 2, duration_ms: 910 },
      uuid: secondUser,
      session_id: sessionId,
    });
    await sdk.push({
      ...assistantFrame("side", [{ type: "text", text: "notes verified", citations: [] }]),
      parent_tool_use_id: "child-tool",
    });
    await sdk.push({
      ...assistantFrame("stray", [{ type: "text", text: "unowned content", citations: [] }]),
      parent_tool_use_id: "unknown",
    });
    await sdk.push({
      type: "system",
      subtype: "task_updated",
      task_id: "bg-child",
      patch: { status: "completed" },
      uuid: thirdUser,
      session_id: sessionId,
    });
    const childEvents = events.flatMap((event) =>
      event.type === "provider_subagent" ? [event.event] : [],
    );
    expect(new Set(childEvents.map((event) => event.id))).toEqual(new Set(["child-tool"]));
    expect(childEvents.find((event) => event.type === "upsert")).toMatchObject({
      id: "child-tool",
      title: "general-purpose",
      description: "Check the changelog",
      status: "running",
    });
    expect(
      childEvents.filter((event) => event.type === "timeline").map((event) => event.item),
    ).toMatchObject([
      { type: "user_message", text: "Check release notes" },
      { type: "assistant_message", text: "notes verified" },
    ]);
    expect(childEvents).toContainEqual(
      expect.objectContaining({
        type: "upsert",
        id: "child-tool",
        subtitle: expect.stringContaining("156 tokens"),
      }),
    );
    expect(childEvents.findLast((event) => event.type === "upsert")).toMatchObject({
      id: "child-tool",
      status: "completed",
    });
    expect(items(events).filter((row) => row.type === "assistant_message")).toEqual([]);
    expect(events.filter((event) => event.type === "turn_started")).toHaveLength(1);
    expect(await session.canStopRuntime?.()).toBe(true);
  });

  it("retries SDK initialization without incompatible external servers and translates later command errors", async () => {
    const f = sandbox();
    const rejected = sdkBoundary();
    const fallback = sdkBoundary();
    const failure = new Error(
      "This Claude Code (version 2.1.300) is too old to read MCP servers from the initialize request",
    );
    rejected.initialize.mockRejectedValueOnce(failure);
    f.queryFactory.mockReturnValueOnce(rejected.query).mockReturnValueOnce(fallback.query);
    const servers = {
      zeta: { type: "stdio", command: "offline-test-only", args: ["fixture"], alwaysLoad: true },
      alpha: { type: "http", url: "https://offline.invalid/fixture" },
    } satisfies NonNullable<AgentSessionConfig["mcpServers"]>;
    const session = await f.create({ mcpServers: servers });
    if (!session.listCommands) throw new Error("Missing Claude commands");
    const events = observe(session);
    expect(await session.listCommands()).toEqual([
      {
        name: "rewind",
        description: "Rewind tracked files to a previous user message",
        argumentHint: "[user_message_uuid]",
      },
    ]);
    expect(f.queryFactory).toHaveBeenCalledTimes(2);
    const [first, second] = f.queryFactory.mock.calls;
    expect(first[0].options).toMatchObject({
      mcpServers: servers,
      mcpServersDelivery: "initialize",
    });
    expect(second[0].options.mcpServers).toBeUndefined();
    expect(second[0].options.mcpServersDelivery).toBeUndefined();
    expect(rejected.close).toHaveBeenCalledTimes(1);
    expect(rejected.commands).not.toHaveBeenCalled();
    expect(items(events)).toEqual([
      {
        type: "notification",
        level: "warning",
        message:
          "Skipped external MCP servers 'alpha', 'zeta' because Claude Code 2.1.300 is older than 2.1.326. Update Claude Code to 2.1.326 or later to re-enable them.",
      },
    ]);
    fallback.commands.mockRejectedValueOnce(failure);
    await expect(session.listCommands()).rejects.toMatchObject({
      message:
        "Update Claude Code to 2.1.326 or later to use MCP servers with Paseo (found 2.1.300).",
      cause: failure,
    });
    expect(f.queryFactory).toHaveBeenCalledTimes(2);
  });
});
