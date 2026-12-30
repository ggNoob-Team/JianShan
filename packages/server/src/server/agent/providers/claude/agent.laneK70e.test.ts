import { describe, expect, it } from "vitest";
import type {
  NonNullableUsage,
  Query,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { ClaudeAgentClient } from "./agent.js";
import type { ClaudeQueryFactory } from "./query.js";
import { collectSessionTurnEvents } from "../test-utils/session-stream-adapter.js";
import type { AgentPersistenceHandle, AgentStreamEvent } from "../../agent-sdk-types.js";

const CWD = "/tmp/claude-lanek70e";
const SESSION_ID = "lane-k70e-session";

function usage(): NonNullableUsage {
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

function init(sessionId = SESSION_ID): SDKMessage {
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
    uuid: "00000000-0000-0000-0000-000000000011",
    session_id: sessionId,
  } satisfies SDKMessage;
}

function assistantText(text: string, uuid: string, sessionId = SESSION_ID): SDKMessage {
  return {
    type: "assistant",
    message: {
      id: `${sessionId}-${uuid}`,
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
    uuid: `00000000-0000-0000-0000-${uuid.padStart(12, "0")}`,
    session_id: sessionId,
  } satisfies SDKMessage;
}

function assistantTool(sessionId = SESSION_ID): SDKMessage {
  return {
    type: "assistant",
    message: {
      id: `${sessionId}-tool-message`,
      container: null,
      content: [
        { type: "tool_use", id: "tool-second-turn", name: "Bash", input: { command: "pwd" } },
      ],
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
    uuid: "00000000-0000-0000-0000-000000000012",
    session_id: sessionId,
  } satisfies SDKMessage;
}

function toolResult(sessionId = SESSION_ID): SDKMessage {
  return {
    type: "user",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "tool-second-turn", content: "/tmp\n" }],
    },
    parent_tool_use_id: null,
    uuid: "00000000-0000-0000-0000-000000000013",
    session_id: sessionId,
  } satisfies SDKMessage;
}

function result(sessionId = SESSION_ID): SDKMessage {
  return {
    type: "result",
    subtype: "success",
    duration_ms: 5,
    duration_api_ms: 3,
    is_error: false,
    num_turns: 1,
    result: "done",
    stop_reason: "end_turn",
    total_cost_usd: 0.01,
    usage: usage(),
    modelUsage: {},
    permission_denials: [],
    uuid: "00000000-0000-0000-0000-000000000014",
    session_id: sessionId,
  } satisfies SDKMessage;
}

class MultiTurnQuery implements Query {
  private readonly queued: SDKMessage[] = [];
  private readonly waiters: Array<(value: IteratorResult<SDKMessage, void>) => void> = [];
  private readonly turns: SDKMessage[][];
  private closed = false;
  private turnIndex = 0;
  closeCalls = 0;

  constructor(
    prompt: string | AsyncIterable<SDKUserMessage>,
    turns: SDKMessage[][],
    sessionId = SESSION_ID,
  ) {
    this.queued.push(init(sessionId));
    this.turns = turns;
    void this.consumePrompt(prompt);
  }

  private async consumePrompt(prompt: string | AsyncIterable<SDKUserMessage>): Promise<void> {
    if (typeof prompt === "string") return;
    for await (const _message of prompt) {
      const script = this.turns[this.turnIndex] ?? [];
      this.turnIndex += 1;
      for (const message of script) this.enqueue(message);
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
    throw error ?? new Error("offline query failed");
  }

  async interrupt(): Promise<undefined> {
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
    while (this.waiters.length > 0) this.waiters.shift()?.({ done: true, value: undefined });
  }
}

function timeline(events: AgentStreamEvent[]): AgentStreamEvent[] {
  return events.filter((event) => event.type === "timeline");
}

describe("Claude agent non-first-turn and recovery boundaries", () => {
  it("reuses one SDK session across turns and maps a second-turn tool lifecycle", async () => {
    const scripts = [
      [assistantText("first reply", "15"), result()],
      [assistantTool(), toolResult(), assistantText("second reply", "16"), result()],
    ];
    const queryFactoryCalls: string[] = [];
    let query: MultiTurnQuery | undefined;
    const queryFactory: ClaudeQueryFactory = ({ prompt }) => {
      queryFactoryCalls.push(typeof prompt === "string" ? prompt : "stream");
      query = new MultiTurnQuery(prompt, scripts);
      return query;
    };
    const session = await new ClaudeAgentClient({
      logger: createTestLogger(),
      queryFactory,
      resolveBinary: async () => "/offline/claude",
    }).createSession({ provider: "claude", cwd: CWD, model: "opus" });

    const first = await collectSessionTurnEvents(session, "first request");
    const second = await collectSessionTurnEvents(session, "second request");

    expect(first.at(-1)).toEqual(expect.objectContaining({ type: "turn_completed" }));
    expect(timeline(second)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          item: expect.objectContaining({
            type: "tool_call",
            callId: "tool-second-turn",
            status: "running",
          }),
        }),
        expect.objectContaining({
          item: expect.objectContaining({
            type: "tool_call",
            callId: "tool-second-turn",
            status: "completed",
          }),
        }),
        expect.objectContaining({
          item: expect.objectContaining({ type: "assistant_message", text: "second reply" }),
        }),
      ]),
    );
    expect(queryFactoryCalls).toEqual(["stream"]);
    await session.close();
    expect(query?.closeCalls).toBe(1);
  });

  it("resumes a persisted Claude session with the native handle and keeps the resumed id", async () => {
    let query: MultiTurnQuery | undefined;
    const queryFactory: ClaudeQueryFactory = ({ prompt }) => {
      query = new MultiTurnQuery(
        prompt,
        [[assistantText("resumed reply", "17", "persisted-session"), result("persisted-session")]],
        "persisted-session",
      );
      return query;
    };
    const handle: AgentPersistenceHandle = {
      provider: "claude",
      sessionId: "persisted-session",
      nativeHandle: "persisted-session",
      metadata: { provider: "claude", cwd: CWD, model: "opus" },
    };
    const session = await new ClaudeAgentClient({
      logger: createTestLogger(),
      queryFactory,
      resolveBinary: async () => "/offline/claude",
    }).resumeSession(handle);

    const events = await collectSessionTurnEvents(session, "continue persisted work");
    expect(events.map((event) => event.type)).toEqual([
      "turn_started",
      "background_work",
      "timeline",
      "turn_completed",
    ]);
    const resumedTimeline = events.find(
      (event) => event.type === "timeline" && event.item.type === "assistant_message",
    );
    expect(resumedTimeline).toEqual(
      expect.objectContaining({
        type: "timeline",
        item: {
          type: "assistant_message",
          text: "resumed reply",
          messageId: "persisted-session-17",
        },
      }),
    );
    expect(events.at(-1)).toEqual(
      expect.objectContaining({
        type: "turn_completed",
        usage: expect.objectContaining({ inputTokens: 2 }),
      }),
    );
    expect(session.id).toBe("persisted-session");
    expect(session.describePersistence()).toMatchObject({
      provider: "claude",
      sessionId: "persisted-session",
      nativeHandle: "persisted-session",
      metadata: expect.objectContaining({ provider: "claude", cwd: CWD, model: "opus" }),
    });
    await session.close();
    expect(query?.closeCalls).toBe(1);
  });
});
