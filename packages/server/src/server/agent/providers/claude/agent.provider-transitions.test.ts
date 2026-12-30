import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type {
  NonNullableUsage,
  Query,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { ClaudeAgentClient } from "./agent.js";
import { type ClaudeQueryFactory, type ClaudeQueryInput } from "./query.js";
import { claudeProjectDirSync } from "./project-dir.js";
import { createTempDirSync, removeTempDirSync } from "../../../../test-utils/temp-dir.js";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { collectSessionTurnEvents } from "../test-utils/session-stream-adapter.js";
import type { AgentSession, AgentStreamEvent } from "../../agent-sdk-types.js";

const SESSION_ID = "provider-transition-session";
const CWD = "/tmp/provider-transition-project";

class ScriptedQuery implements Query {
  public closeCalls = 0;
  public interruptCalls = 0;

  private readonly queued: SDKMessage[] = [];
  private readonly waiters: Array<(result: IteratorResult<SDKMessage, void>) => void> = [];
  private closed = false;

  public constructor(
    prompt: string | AsyncIterable<SDKUserMessage>,
    private readonly turns: SDKMessage[][],
  ) {
    void this.consumePrompt(prompt);
  }

  private async consumePrompt(prompt: string | AsyncIterable<SDKUserMessage>): Promise<void> {
    if (typeof prompt === "string") {
      this.finish();
      return;
    }
    for await (const _message of prompt) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      const script = this.turns.shift() ?? [];
      for (const message of script) {
        this.enqueue(message);
      }
    }
    this.finish();
  }

  private enqueue(message: SDKMessage): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ done: false, value: message });
    } else {
      this.queued.push(message);
    }
  }

  private finish(): void {
    if (this.closed) return;
    this.closed = true;
    while (this.waiters.length > 0) {
      this.waiters.shift()?.({ done: true, value: undefined });
    }
  }

  public next(): Promise<IteratorResult<SDKMessage, void>> {
    const message = this.queued.shift();
    if (message) return Promise.resolve({ done: false, value: message });
    if (this.closed) return Promise.resolve({ done: true, value: undefined });
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  public return(): Promise<IteratorResult<SDKMessage, void>> {
    this.close();
    return Promise.resolve({ done: true, value: undefined });
  }

  public throw(error?: unknown): Promise<IteratorResult<SDKMessage, void>> {
    this.close();
    return Promise.reject(error ?? new Error("Scripted Claude query failed"));
  }

  public [Symbol.asyncIterator](): AsyncGenerator<SDKMessage, void> {
    return this;
  }

  public async interrupt(): Promise<undefined> {
    this.interruptCalls += 1;
    return undefined;
  }

  public async setPermissionMode(): Promise<undefined> {
    return undefined;
  }
  public async setMcpPermissionModeOverride(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  public async setModel(): Promise<void> {}
  public async setMaxThinkingTokens(): Promise<void> {}
  public async applyFlagSettings(): Promise<void> {}
  public async initializationResult(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  public async reinitialize(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  public async supportedCommands(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  public async supportedModels(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  public async supportedAgents(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  public async mcpServerStatus(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  public async getContextUsage(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  public async usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  public async readFile(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  public async reloadPlugins(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  public async reloadSkills(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  public async accountInfo(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  public async rewindFiles(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  public async seedReadState(): Promise<void> {}
  public async reconnectMcpServer(): Promise<void> {}
  public async toggleMcpServer(): Promise<void> {}
  public async setMcpServers(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  async updateSettings(): Promise<void> {}
  async reloadOutputStyles(): Promise<never> {
    throw new Error("unused");
  }
  async readMcpResource(): Promise<never> {
    throw new Error("unused");
  }
  public async streamInput(): Promise<void> {}
  public async stopTask(): Promise<void> {}
  public async backgroundTasks(): Promise<boolean> {
    return false;
  }

  public close(): void {
    this.closeCalls += 1;
    this.finish();
  }
}

function createQueryFactory(scripts: SDKMessage[][]): {
  factory: ClaudeQueryFactory;
  queries: ScriptedQuery[];
} {
  const remaining = [...scripts];
  const queries: ScriptedQuery[] = [];
  const factory: ClaudeQueryFactory = ({ prompt }: ClaudeQueryInput) => {
    const query = new ScriptedQuery(prompt, remaining);
    queries.push(query);
    return query;
  };
  return { factory, queries };
}

function createInitMessage(sessionId = SESSION_ID): SDKMessage {
  return {
    type: "system",
    subtype: "init",
    apiKeySource: "none",
    claude_code_version: "2.1.220",
    cwd: CWD,
    tools: [],
    mcp_servers: [],
    model: "claude-sonnet-4-6",
    permissionMode: "default",
    slash_commands: [],
    output_style: "default",
    skills: [],
    plugins: [],
    uuid: "00000000-0000-0000-0000-000000000001",
    session_id: sessionId,
  } satisfies SDKMessage;
}

function createUsage(): NonNullableUsage {
  return {
    input_tokens: 2,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 1,
    output_tokens: 3,
    cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 },
    inference_geo: "local",
    iterations: [],
    output_tokens_details: { thinking_tokens: 0 },
    server_tool_use: { web_fetch_requests: 0, web_search_requests: 0 },
    service_tier: "standard",
    speed: "standard",
  };
}

function createSuccessResult(sessionId = SESSION_ID): SDKMessage {
  return {
    type: "result",
    subtype: "success",
    duration_ms: 10,
    duration_api_ms: 8,
    is_error: false,
    num_turns: 1,
    result: "done",
    stop_reason: "end_turn",
    total_cost_usd: 0.01,
    usage: createUsage(),
    modelUsage: {},
    permission_denials: [],
    uuid: "00000000-0000-0000-0000-000000000002",
    session_id: sessionId,
  } satisfies SDKMessage;
}

function createErrorResult(sessionId = SESSION_ID): SDKMessage {
  return {
    type: "result",
    subtype: "error_during_execution",
    duration_ms: 10,
    duration_api_ms: 8,
    is_error: true,
    num_turns: 1,
    stop_reason: null,
    total_cost_usd: 0,
    usage: createUsage(),
    modelUsage: {},
    permission_denials: [],
    errors: ["Claude fixture failed"],
    uuid: "00000000-0000-0000-0000-000000000003",
    session_id: sessionId,
  } satisfies SDKMessage;
}

function createAssistantText(sessionId = SESSION_ID): SDKMessage {
  return {
    type: "assistant",
    message: {
      id: `${sessionId}-assistant`,
      container: null,
      content: [{ type: "text", text: "hello from Claude", citations: [] }],
      context_management: null,
      diagnostics: null,
      model: "claude-sonnet-4-6",
      role: "assistant",
      stop_details: null,
      stop_reason: "end_turn",
      stop_sequence: null,
      type: "message",
      usage: createUsage(),
    },
    parent_tool_use_id: null,
    uuid: "00000000-0000-0000-0000-000000000004",
    session_id: sessionId,
  } satisfies SDKMessage;
}

function createAssistantToolUse(sessionId = SESSION_ID): SDKMessage {
  return {
    type: "assistant",
    message: {
      id: `${sessionId}-tool-assistant`,
      container: null,
      content: [{ type: "tool_use", id: "tool-1", name: "Bash", input: { command: "pwd" } }],
      context_management: null,
      diagnostics: null,
      model: "claude-sonnet-4-6",
      role: "assistant",
      stop_details: null,
      stop_reason: "tool_use",
      stop_sequence: null,
      type: "message",
      usage: createUsage(),
    },
    parent_tool_use_id: null,
    uuid: "00000000-0000-0000-0000-000000000005",
    session_id: sessionId,
  } satisfies SDKMessage;
}

function createToolResult(sessionId = SESSION_ID): SDKMessage {
  return {
    type: "user",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "tool-1", content: "/tmp" }],
    },
    parent_tool_use_id: null,
    uuid: "00000000-0000-0000-0000-000000000006",
    session_id: sessionId,
  } satisfies SDKMessage;
}

async function createSession(
  scripts: SDKMessage[][],
): Promise<{ session: AgentSession; queries: ScriptedQuery[] }> {
  const query = createQueryFactory(scripts);
  const client = new ClaudeAgentClient({
    logger: createTestLogger(),
    queryFactory: query.factory,
    resolveBinary: async () => "/test/claude/bin",
  });
  const session = await client.createSession({ provider: "claude", cwd: CWD });
  return { session, queries: query.queries };
}

function timelineItems(events: AgentStreamEvent[]): AgentStreamEvent[] {
  return events.filter((event) => event.type === "timeline");
}

describe("Claude provider state and history transitions", () => {
  it("emits the provider lifecycle and assistant timeline for a successful turn", async () => {
    const { session } = await createSession([
      [createInitMessage(), createAssistantText(), createSuccessResult()],
    ]);
    try {
      const events = await collectSessionTurnEvents(session, "say hello");
      expect(events.map((event) => event.type)).toEqual([
        "turn_started",
        "background_work",
        "thread_started",
        "timeline",
        "turn_completed",
      ]);
      expect(timelineItems(events)).toEqual([
        expect.objectContaining({
          item: {
            type: "assistant_message",
            text: "hello from Claude",
            messageId: "provider-transition-session-assistant",
          },
        }),
      ]);
    } finally {
      await session.close();
    }
  });

  it("maps a live Bash tool request and its result into running and completed tool calls", async () => {
    const { session } = await createSession([
      [createInitMessage(), createAssistantToolUse(), createToolResult(), createSuccessResult()],
    ]);
    try {
      const events = await collectSessionTurnEvents(session, "inspect the directory");
      const toolCalls = timelineItems(events).filter(
        (event) => event.type === "timeline" && event.item.type === "tool_call",
      );
      expect(toolCalls).toEqual([
        expect.objectContaining({
          item: expect.objectContaining({
            type: "tool_call",
            callId: "tool-1",
            name: "Bash",
            status: "running",
          }),
        }),
        expect.objectContaining({
          item: expect.objectContaining({
            type: "tool_call",
            callId: "tool-1",
            name: "Bash",
            status: "completed",
          }),
        }),
      ]);
    } finally {
      await session.close();
    }
  });

  it("emits a failed terminal transition with the provider error instead of hanging the turn", async () => {
    const { session } = await createSession([[createInitMessage(), createErrorResult()]]);
    try {
      const events = await collectSessionTurnEvents(session, "fail deterministically");
      expect(events.at(-1)).toEqual(
        expect.objectContaining({
          type: "turn_failed",
          error: "Claude fixture failed",
        }),
      );
    } finally {
      await session.close();
    }
  });

  it("cleans the active query and pending subscriber state when a session closes", async () => {
    const { session, queries } = await createSession([[createInitMessage()]]);
    const received: AgentStreamEvent[] = [];
    const unsubscribe = session.subscribe((event) => received.push(event));
    await session.startTurn("hold the scripted query");
    await new Promise<void>((resolve) => setImmediate(resolve));

    await session.close();
    unsubscribe();
    await session.close();

    expect(queries).toHaveLength(1);
    expect(queries[0]?.closeCalls).toBe(1);
    expect(queries[0]?.interruptCalls).toBe(0);
    expect(received.filter((event) => event.type === "turn_canceled")).toEqual([]);
  });

  it("rejects new foreground work after cleanup has made the session closed", async () => {
    const { session } = await createSession([[]]);
    await session.close();

    await expect(session.startTurn("after close")).rejects.toThrow("Claude session is closed");
  });

  it("replays persisted history once and then reports an empty history stream", async () => {
    const root = createTempDirSync("claude-provider-transition-history-");
    const cwd = path.join(root, "repo");
    const configDir = path.join(root, "claude-config");
    mkdirSync(cwd, { recursive: true });
    const historyDir = claudeProjectDirSync(cwd, { configDir });
    mkdirSync(historyDir, { recursive: true });
    writeFileSync(
      path.join(historyDir, `${SESSION_ID}.jsonl`),
      [
        JSON.stringify({
          type: "user",
          message: { role: "user", content: "persisted prompt" },
        }),
        JSON.stringify({
          type: "assistant",
          message: { role: "assistant", content: [{ type: "text", text: "persisted answer" }] },
        }),
      ].join("\n"),
    );

    try {
      const client = new ClaudeAgentClient({ logger: createTestLogger() });
      const session = await client.resumeSession(
        { provider: "claude", sessionId: SESSION_ID },
        { cwd },
        { env: { CLAUDE_CONFIG_DIR: configDir } },
      );
      try {
        const first = [];
        for await (const event of session.streamHistory()) first.push(event);
        const second = [];
        for await (const event of session.streamHistory()) second.push(event);

        expect(first).toEqual([
          expect.objectContaining({ item: { type: "user_message", text: "persisted prompt" } }),
          expect.objectContaining({
            item: { type: "assistant_message", text: "persisted answer" },
          }),
        ]);
        expect(second).toEqual([]);
      } finally {
        await session.close();
      }
    } finally {
      removeTempDirSync(root);
    }
  });

  it("replays persisted tool output as a completed mapped tool call", async () => {
    const root = createTempDirSync("claude-provider-transition-tool-history-");
    const cwd = path.join(root, "repo");
    const configDir = path.join(root, "claude-config");
    mkdirSync(cwd, { recursive: true });
    const historyDir = claudeProjectDirSync(cwd, { configDir });
    mkdirSync(historyDir, { recursive: true });
    writeFileSync(
      path.join(historyDir, `${SESSION_ID}.jsonl`),
      [
        JSON.stringify({
          type: "assistant",
          message: {
            role: "assistant",
            content: [
              { type: "tool_use", id: "history-tool", name: "Bash", input: { command: "pwd" } },
            ],
          },
        }),
        JSON.stringify({
          type: "user",
          message: {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: "history-tool", content: "/tmp" }],
          },
          toolUseResult: { stdout: "/tmp\n", stderr: "", interrupted: false },
        }),
      ].join("\n"),
    );

    try {
      const client = new ClaudeAgentClient({ logger: createTestLogger() });
      const session = await client.resumeSession(
        { provider: "claude", sessionId: SESSION_ID },
        { cwd },
        { env: { CLAUDE_CONFIG_DIR: configDir } },
      );
      try {
        const items: AgentStreamEvent[] = [];
        for await (const event of session.streamHistory()) items.push(event);
        expect(items).toContainEqual(
          expect.objectContaining({
            item: expect.objectContaining({
              type: "tool_call",
              callId: "history-tool",
              name: "Bash",
              status: "completed",
            }),
          }),
        );
      } finally {
        await session.close();
      }
    } finally {
      removeTempDirSync(root);
    }
  });

  it("keeps lifecycle events isolated after a subscriber unsubscribes", async () => {
    const { session } = await createSession([[createInitMessage(), createSuccessResult()]]);
    try {
      const first: AgentStreamEvent[] = [];
      const second: AgentStreamEvent[] = [];
      const unsubscribe = session.subscribe((event) => first.push(event));
      session.subscribe((event) => second.push(event));
      unsubscribe();

      await collectSessionTurnEvents(session, "only the second subscriber");

      expect(first).toEqual([]);
      expect(second.map((event) => event.type)).toEqual([
        "turn_started",
        "background_work",
        "thread_started",
        "turn_completed",
        "session_metrics_updated",
      ]);
    } finally {
      await session.close();
    }
  });
});
