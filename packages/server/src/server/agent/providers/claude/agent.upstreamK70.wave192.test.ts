import { describe, expect, it } from "vitest";
import type {
  CanUseTool,
  NonNullableUsage,
  Query,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { ClaudeAgentClient } from "./agent.js";
import { collectSessionTurnEvents } from "../test-utils/session-stream-adapter.js";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import type { AgentStreamEvent } from "../../agent-sdk-types.js";

const CWD = "/tmp/claude-upstream-k70";
const SESSION_ID = "claude-upstream-k70";

function usage(): NonNullableUsage {
  return {
    input_tokens: 1,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    output_tokens: 1,
    cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 },
    inference_geo: "local",
    iterations: [],
    output_tokens_details: { thinking_tokens: 0 },
    server_tool_use: { web_fetch_requests: 0, web_search_requests: 0 },
    service_tier: "standard",
    speed: "standard",
  };
}

function init(): SDKMessage {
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
    uuid: "00000000-0000-0000-0000-000000000081",
    session_id: SESSION_ID,
  } satisfies SDKMessage;
}

function assistant(text: string, uuid: string): SDKMessage {
  return {
    type: "assistant",
    message: {
      id: `message-${uuid}`,
      container: null,
      content: [{ type: "text", text, citations: [] }],
      context_management: null,
      diagnostics: null,
      model: "claude-sonnet-4-6",
      role: "assistant",
      stop_details: null,
      stop_reason: "end_turn",
      stop_sequence: null,
      type: "message",
      usage: usage(),
    },
    parent_tool_use_id: null,
    uuid: `00000000-0000-0000-0000-0000000000${uuid}`,
    session_id: SESSION_ID,
  } satisfies SDKMessage;
}

function terminal(subtype: "success" | "error_during_execution", error?: string): SDKMessage {
  if (subtype === "success") {
    return {
      type: "result",
      subtype,
      duration_ms: 1,
      duration_api_ms: 1,
      is_error: false,
      num_turns: 1,
      result: "done",
      stop_reason: "end_turn",
      total_cost_usd: 0,
      usage: usage(),
      modelUsage: {},
      permission_denials: [],
      uuid: "00000000-0000-0000-0000-000000000091",
      session_id: SESSION_ID,
    } satisfies SDKMessage;
  }
  return {
    type: "result",
    subtype,
    duration_ms: 1,
    duration_api_ms: 1,
    is_error: true,
    num_turns: 1,
    stop_reason: null,
    total_cost_usd: 0,
    usage: usage(),
    modelUsage: {},
    permission_denials: [],
    errors: [error ?? "Claude upstream failure"],
    uuid: "00000000-0000-0000-0000-000000000092",
    session_id: SESSION_ID,
  } satisfies SDKMessage;
}

function assistantToolUse(): SDKMessage {
  return {
    type: "assistant",
    message: {
      id: "message-tool-202",
      container: null,
      content: [{ type: "tool_use", id: "tool-202", name: "Bash", input: { command: "pwd" } }],
      context_management: null,
      diagnostics: null,
      model: "claude-sonnet-4-6",
      role: "assistant",
      stop_details: null,
      stop_reason: "tool_use",
      stop_sequence: null,
      type: "message",
      usage: usage(),
    },
    parent_tool_use_id: null,
    uuid: "00000000-0000-0000-0000-000000000093",
    session_id: SESSION_ID,
  } satisfies SDKMessage;
}

function toolResult(): SDKMessage {
  return {
    type: "user",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "tool-202", content: "/tmp\n" }],
    },
    parent_tool_use_id: null,
    uuid: "00000000-0000-0000-0000-000000000094",
    session_id: SESSION_ID,
  } satisfies SDKMessage;
}

class QueryFixture implements Query {
  private readonly queued: SDKMessage[] = [init()];
  private readonly waiters: Array<(value: IteratorResult<SDKMessage, void>) => void> = [];
  private readonly scripts: SDKMessage[][];
  private closed = false;
  private index = 0;
  readonly modes: string[] = [];
  readonly models: Array<string | undefined> = [];
  interruptCalls = 0;
  closeCalls = 0;

  constructor(prompt: string | AsyncIterable<SDKUserMessage>, scripts: SDKMessage[][]) {
    this.scripts = scripts;
    void this.consume(prompt);
  }
  private async consume(prompt: string | AsyncIterable<SDKUserMessage>): Promise<void> {
    if (typeof prompt === "string") return;
    for await (const _message of prompt) {
      for (const message of this.scripts[this.index] ?? []) this.enqueue(message);
      this.index += 1;
    }
  }
  private enqueue(message: SDKMessage): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) waiter({ done: false, value: message });
    else this.queued.push(message);
  }
  async next(): Promise<IteratorResult<SDKMessage, void>> {
    const message = this.queued.shift();
    if (message) return { done: false, value: message };
    if (this.closed) return { done: true, value: undefined };
    return await new Promise((resolve) => this.waiters.push(resolve));
  }
  async return(): Promise<IteratorResult<SDKMessage, void>> {
    this.close();
    return { done: true, value: undefined };
  }
  async throw(error?: unknown): Promise<IteratorResult<SDKMessage, void>> {
    this.close();
    throw error ?? new Error("query failed");
  }
  async interrupt(): Promise<undefined> {
    this.interruptCalls += 1;
    return undefined;
  }
  async setPermissionMode(mode: Parameters<Query["setPermissionMode"]>[0]): Promise<undefined> {
    this.modes.push(mode);
    return undefined;
  }
  async setMcpPermissionModeOverride(): Promise<{ warning?: string }> {
    return {};
  }
  async setModel(model?: string): Promise<void> {
    this.models.push(model);
  }
  async setMaxThinkingTokens(): Promise<void> {}
  async applyFlagSettings(): Promise<void> {}
  async initializationResult(): Promise<never> {
    throw new Error("unused");
  }
  async reinitialize(): Promise<never> {
    throw new Error("unused");
  }
  async supportedCommands(): Promise<never> {
    throw new Error("unused");
  }
  async supportedModels(): Promise<never> {
    throw new Error("unused");
  }
  async supportedAgents(): Promise<never> {
    throw new Error("unused");
  }
  async mcpServerStatus(): Promise<never> {
    throw new Error("unused");
  }
  async getContextUsage(): Promise<never> {
    throw new Error("unused");
  }
  async usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(): Promise<never> {
    throw new Error("unused");
  }
  async readFile(): Promise<never> {
    throw new Error("unused");
  }
  async reloadPlugins(): Promise<never> {
    throw new Error("unused");
  }
  async reloadSkills(): Promise<never> {
    throw new Error("unused");
  }
  async accountInfo(): Promise<never> {
    throw new Error("unused");
  }
  async rewindFiles(): Promise<never> {
    throw new Error("unused");
  }
  async seedReadState(): Promise<void> {}
  async reconnectMcpServer(): Promise<void> {}
  async toggleMcpServer(): Promise<void> {}
  async setMcpServers(): Promise<never> {
    throw new Error("unused");
  }
  async updateSettings(): Promise<void> {}
  async reloadOutputStyles(): Promise<never> {
    throw new Error("unused");
  }
  async readMcpResource(): Promise<never> {
    throw new Error("unused");
  }
  async streamInput(): Promise<void> {}
  async stopTask(): Promise<void> {}
  async backgroundTasks(): Promise<boolean> {
    return false;
  }
  [Symbol.asyncIterator](): AsyncGenerator<SDKMessage, void> {
    return this;
  }
  close(): void {
    this.closeCalls += 1;
    this.closed = true;
    while (this.waiters.length) this.waiters.shift()?.({ done: true, value: undefined });
  }
}

describe("Claude upstream K70 Wave192 stream and recovery behavior", () => {
  it("maps a streamed assistant tool lifecycle and releases the query", async () => {
    let query: QueryFixture | undefined;
    const session = await new ClaudeAgentClient({
      logger: createTestLogger(),
      queryFactory: ({ prompt }) => {
        query = new QueryFixture(prompt, [[assistant("tool result", "201"), terminal("success")]]);
        return query;
      },
      resolveBinary: async () => "/offline/claude",
    }).createSession({ provider: "claude", cwd: CWD });
    const events = await collectSessionTurnEvents(session, "tool lifecycle");
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "thread_started" }),
        expect.objectContaining({
          type: "timeline",
          item: { type: "assistant_message", text: "tool result", messageId: "message-201" },
        }),
        expect.objectContaining({ type: "turn_completed" }),
      ]),
    );
    await session.close();
    expect(query?.closeCalls).toBe(1);
  });

  it("maps a real SDK tool request and result into running/completed timeline events", async () => {
    let query: QueryFixture | undefined;
    const session = await new ClaudeAgentClient({
      logger: createTestLogger(),
      queryFactory: ({ prompt }) => {
        query = new QueryFixture(prompt, [[assistantToolUse(), toolResult(), terminal("success")]]);
        return query;
      },
      resolveBinary: async () => "/offline/claude",
    }).createSession({ provider: "claude", cwd: CWD });
    const events = await collectSessionTurnEvents(session, "run a tool");
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          item: expect.objectContaining({
            type: "tool_call",
            callId: "tool-202",
            status: "running",
          }),
        }),
        expect.objectContaining({
          item: expect.objectContaining({
            type: "tool_call",
            callId: "tool-202",
            status: "completed",
          }),
        }),
        expect.objectContaining({
          type: "turn_completed",
          usage: expect.objectContaining({ inputTokens: 1 }),
        }),
      ]),
    );
    await session.close();
    expect(query?.closeCalls).toBe(1);
  });

  it("enters plan permission, denies the tool, and clears the request", async () => {
    let canUseTool: CanUseTool | undefined;
    const query = new QueryFixture("unused", [[]]);
    const session = await new ClaudeAgentClient({
      logger: createTestLogger(),
      queryFactory: ({ options }) => {
        canUseTool = options.canUseTool;
        return query;
      },
      resolveBinary: async () => "/offline/claude",
    }).createSession({ provider: "claude", cwd: CWD, modeId: "plan" });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    await session.setMode("plan");
    if (!canUseTool) throw new Error("Claude SDK permission callback was not installed");
    const pending = canUseTool(
      "Bash",
      { command: "rm -rf /tmp/no" },
      {
        signal: new AbortController().signal,
        toolUseID: "permission-202",
        requestId: "request-202",
      },
    );
    const request = events.find(
      (event): event is Extract<AgentStreamEvent, { type: "permission_requested" }> =>
        event.type === "permission_requested",
    );
    if (!request) throw new Error("Claude did not publish the permission request");
    await session.respondToPermission(request.request.id, {
      behavior: "deny",
      message: "Denied in test",
    });
    await expect(pending).resolves.toEqual({ behavior: "deny", message: "Denied in test" });
    expect(session.getPendingPermissions()).toEqual([]);
    await session.close();
  });

  it("rejects a concurrent foreground turn and clears the active turn after interruption", async () => {
    const query = new QueryFixture("unused", [[]]);
    const session = await new ClaudeAgentClient({
      logger: createTestLogger(),
      queryFactory: () => query,
      resolveBinary: async () => "/offline/claude",
    }).createSession({ provider: "claude", cwd: CWD });
    const first = await session.startTurn("first active turn");
    await expect(session.startTurn("duplicate active turn")).rejects.toThrow(
      "A foreground turn is already active",
    );
    await session.interrupt();
    expect(query.interruptCalls).toBe(1);
    expect(first.turnId).toMatch(/^foreground-turn-/);
    await session.close();
  });

  it("publishes Claude capability modes and runtime identity before a prompt", async () => {
    const query = new QueryFixture("unused", [[]]);
    const session = await new ClaudeAgentClient({
      logger: createTestLogger(),
      queryFactory: () => query,
      resolveBinary: async () => "/offline/claude",
    }).createSession({ provider: "claude", cwd: CWD, model: "opus", modeId: "default" });
    expect(await session.getAvailableModes()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "default" }),
        expect.objectContaining({ id: "plan" }),
      ]),
    );
    expect(await session.getCurrentMode()).toBe("default");
    expect(await session.getRuntimeInfo()).toMatchObject({
      provider: "claude",
      sessionId: null,
      modeId: "default",
    });
    await session.close();
  });

  it("rejects invalid permission mode before starting the SDK query", async () => {
    const query = new QueryFixture("unused", [[]]);
    const session = await new ClaudeAgentClient({
      logger: createTestLogger(),
      queryFactory: () => query,
      resolveBinary: async () => "/offline/claude",
    }).createSession({ provider: "claude", cwd: CWD });
    await expect(session.setMode("not-a-claude-mode")).rejects.toThrow("Invalid mode");
    expect(query.modes).toEqual([]);
    await session.close();
  });
});
