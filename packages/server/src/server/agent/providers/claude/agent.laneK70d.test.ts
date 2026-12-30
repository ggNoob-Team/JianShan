import { describe, expect, it } from "vitest";
import type { NonNullableUsage, Query, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { ClaudeAgentClient } from "./agent.js";
import { type ClaudeQueryFactory } from "./query.js";
import { collectSessionTurnEvents } from "../test-utils/session-stream-adapter.js";
import type { AgentStreamEvent } from "../../agent-sdk-types.js";

const SESSION_ID = "lane-k70d-session";
const CWD = "/tmp/claude-lane-k70d";

function createUsage(): NonNullableUsage {
  return {
    input_tokens: 4,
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

function createAssistantToolMessage(sessionId = SESSION_ID): SDKMessage {
  return {
    type: "assistant",
    message: {
      id: `${sessionId}-tool-message`,
      container: null,
      content: [{ type: "tool_use", id: "tool-lane-1", name: "Bash", input: { command: "pwd" } }],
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

function createToolResultMessage(sessionId = SESSION_ID): SDKMessage {
  return {
    type: "user",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "tool-lane-1", content: "/workspace\n" }],
    },
    parent_tool_use_id: null,
    uuid: "00000000-0000-0000-0000-000000000006",
    session_id: sessionId,
  } satisfies SDKMessage;
}

function createAssistantTextMessage(sessionId = SESSION_ID): SDKMessage {
  return {
    type: "assistant",
    message: {
      id: `${sessionId}-text-message`,
      container: null,
      content: [{ type: "text", text: "finished locally", citations: [] }],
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
    uuid: "00000000-0000-0000-0000-000000000007",
    session_id: sessionId,
  } satisfies SDKMessage;
}

function createSuccessMessage(sessionId = SESSION_ID): SDKMessage {
  return {
    type: "result",
    subtype: "success",
    duration_ms: 10,
    duration_api_ms: 8,
    is_error: false,
    num_turns: 1,
    result: "finished locally",
    stop_reason: "end_turn",
    total_cost_usd: 0.004,
    usage: createUsage(),
    modelUsage: {
      opus: {
        inputTokens: 4,
        outputTokens: 3,
        cacheReadInputTokens: 1,
        cacheCreationInputTokens: 0,
        webSearchRequests: 0,
        costUSD: 0.004,
        contextWindow: 200_000,
        maxOutputTokens: 4_096,
      },
    },
    permission_denials: [],
    uuid: "00000000-0000-0000-0000-000000000008",
    session_id: sessionId,
  } satisfies SDKMessage;
}

function createFailureMessage(sessionId = SESSION_ID): SDKMessage {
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
    errors: ["offline Claude fixture failed"],
    uuid: "00000000-0000-0000-0000-000000000009",
    session_id: sessionId,
  } satisfies SDKMessage;
}

class ScriptedQuery implements Query {
  private readonly messages: SDKMessage[];
  private readonly holdOpen: boolean;
  private closed = false;
  private readonly waiters: Array<(result: IteratorResult<SDKMessage, void>) => void> = [];
  private nextIndex = 0;
  public closeCalls = 0;
  public interruptCalls = 0;

  constructor(messages: SDKMessage[], holdOpen = false) {
    this.messages = messages;
    this.holdOpen = holdOpen;
  }

  async next(): Promise<IteratorResult<SDKMessage, void>> {
    const message = this.messages[this.nextIndex];
    if (message) {
      this.nextIndex += 1;
      return { done: false, value: message };
    }
    if (this.closed || !this.holdOpen) {
      return { done: true, value: undefined };
    }
    return await new Promise((resolve) => this.waiters.push(resolve));
  }

  async return(): Promise<IteratorResult<SDKMessage, void>> {
    this.close();
    return { done: true, value: undefined };
  }

  async throw(error?: unknown): Promise<IteratorResult<SDKMessage, void>> {
    this.close();
    throw error ?? new Error("Scripted Claude query failed");
  }

  async interrupt(): Promise<undefined> {
    this.interruptCalls += 1;
    return undefined;
  }

  async setPermissionMode(): Promise<undefined> {
    return undefined;
  }
  async setMcpPermissionModeOverride(): Promise<{ warning?: string }> {
    return {};
  }
  async setModel(): Promise<void> {}
  async setMaxThinkingTokens(): Promise<void> {}
  async applyFlagSettings(): Promise<void> {}
  async initializationResult(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  async reinitialize(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  async supportedCommands(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  async supportedModels(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  async supportedAgents(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  async mcpServerStatus(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  async getContextUsage(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  async usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  async readFile(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  async reloadPlugins(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  async reloadSkills(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  async accountInfo(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  async rewindFiles(): Promise<never> {
    throw new Error("unused scripted query control");
  }
  async seedReadState(): Promise<void> {}
  async reconnectMcpServer(): Promise<void> {}
  async toggleMcpServer(): Promise<void> {}
  async setMcpServers(): Promise<never> {
    throw new Error("unused scripted query control");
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
    while (this.waiters.length > 0) {
      this.waiters.shift()?.({ done: true, value: undefined });
    }
  }
}

function createSession(query: ScriptedQuery) {
  const queryFactory: ClaudeQueryFactory = () => query;
  return new ClaudeAgentClient({
    logger: createTestLogger(),
    queryFactory,
    resolveBinary: async () => "/offline/claude",
  }).createSession({ provider: "claude", cwd: CWD, model: "opus" });
}

function timelineEvents(events: AgentStreamEvent[]): AgentStreamEvent[] {
  return events.filter((event) => event.type === "timeline");
}

describe("Claude agent offline SDK boundary flows", () => {
  it("streams a tool lifecycle, assistant output, usage, and releases the SDK query", async () => {
    const query = new ScriptedQuery(
      [
        createInitMessage(),
        createAssistantToolMessage(),
        createToolResultMessage(),
        createAssistantTextMessage(),
        createSuccessMessage(),
      ],
      true,
    );
    const session = await createSession(query);

    const events = await collectSessionTurnEvents(session, "inspect the workspace");
    expect(events.map((event) => event.type)).toEqual([
      "turn_started",
      "background_work",
      "thread_started",
      "timeline",
      "timeline",
      "timeline",
      "turn_completed",
    ]);
    expect(timelineEvents(events)).toEqual([
      expect.objectContaining({
        item: expect.objectContaining({
          type: "tool_call",
          callId: "tool-lane-1",
          name: "Bash",
          status: "running",
        }),
      }),
      expect.objectContaining({
        item: expect.objectContaining({
          type: "tool_call",
          callId: "tool-lane-1",
          status: "completed",
          detail: expect.objectContaining({
            type: "shell",
            command: "pwd",
            output: "/workspace\n",
          }),
        }),
      }),
      expect.objectContaining({
        item: expect.objectContaining({ type: "assistant_message", text: "finished locally" }),
      }),
    ]);
    expect(events.at(-1)).toEqual(
      expect.objectContaining({
        type: "turn_completed",
        usage: expect.objectContaining({
          inputTokens: 4,
          cachedInputTokens: 1,
          outputTokens: 3,
          totalCostUsd: 0.004,
          contextWindowMaxTokens: 200_000,
        }),
      }),
    );

    await session.close();
    expect(query.closeCalls).toBe(1);
    expect(query.interruptCalls).toBe(0);
  });

  it("emits a typed failure and releases the query after an SDK execution error", async () => {
    const query = new ScriptedQuery([createInitMessage(), createFailureMessage()], true);
    const session = await createSession(query);

    const events = await collectSessionTurnEvents(session, "trigger an offline failure");
    expect(events.at(-1)).toEqual(
      expect.objectContaining({
        type: "turn_failed",
        provider: "claude",
        error: "offline Claude fixture failed",
      }),
    );
    expect(events.some((event) => event.type === "turn_completed")).toBe(false);

    await session.close();
    expect(query.closeCalls).toBe(1);
  });

  it("interrupts an active turn once, emits cancellation, and closes the pending SDK iterator", async () => {
    const query = new ScriptedQuery([createInitMessage()], true);
    const session = await createSession(query);
    const received: AgentStreamEvent[] = [];
    const unsubscribe = session.subscribe((event) => received.push(event));

    const turn = await session.startTurn("hold the offline SDK turn");
    expect(turn.turnId).toMatch(/^foreground-turn-[0-9a-f-]+-1$/);
    await session.interrupt();

    expect(received).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "turn_started", turnId: turn.turnId }),
        expect.objectContaining({
          type: "turn_canceled",
          provider: "claude",
          reason: "Interrupted",
          turnId: turn.turnId,
        }),
      ]),
    );
    expect(query.interruptCalls).toBe(1);

    unsubscribe();
    await session.close();
    expect(query.closeCalls).toBe(2);
  });
});
