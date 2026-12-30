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
import { ClaudeTaskProtocolSource } from "./subagents/live-source.js";

const SESSION_ID = "lane-k70i-session";
const CWD = "/tmp/claude-lanek70i";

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
    uuid: "00000000-0000-0000-0000-000000000041",
    session_id: SESSION_ID,
  } satisfies SDKMessage;
}

function assistant(text: string, id: string): SDKMessage {
  return {
    type: "assistant",
    message: {
      id: `${SESSION_ID}-${id}`,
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
    uuid: `00000000-0000-0000-0000-0000000000${id}`,
    session_id: SESSION_ID,
  } satisfies SDKMessage;
}

function result(subtype: "success" | "error_during_execution", text: string): SDKMessage {
  return subtype === "success"
    ? {
        type: "result",
        subtype,
        duration_ms: 5,
        duration_api_ms: 3,
        is_error: false,
        num_turns: 1,
        result: text,
        stop_reason: "end_turn",
        total_cost_usd: 0.01,
        usage: usage(),
        modelUsage: {},
        permission_denials: [],
        uuid: "00000000-0000-0000-0000-000000000051",
        session_id: SESSION_ID,
      }
    : {
        type: "result",
        subtype,
        duration_ms: 5,
        duration_api_ms: 3,
        is_error: true,
        num_turns: 1,
        stop_reason: null,
        total_cost_usd: 0,
        usage: usage(),
        modelUsage: {},
        permission_denials: [],
        errors: [text],
        uuid: "00000000-0000-0000-0000-000000000052",
        session_id: SESSION_ID,
      };
}

class CrossTurnQuery implements Query {
  private readonly queued: SDKMessage[] = [init()];
  private readonly waiters: Array<(value: IteratorResult<SDKMessage, void>) => void> = [];
  private readonly scripts: SDKMessage[][];
  private closed = false;
  private scriptIndex = 0;
  closeCalls = 0;

  constructor(prompt: string | AsyncIterable<SDKUserMessage>, scripts: SDKMessage[][]) {
    this.scripts = scripts;
    void this.consume(prompt);
  }

  private async consume(prompt: string | AsyncIterable<SDKUserMessage>): Promise<void> {
    if (typeof prompt === "string") return;
    for await (const _message of prompt) {
      const script = this.scripts[this.scriptIndex] ?? [];
      this.scriptIndex += 1;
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
    throw error ?? new Error("offline query failure");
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

function createClient(queryFactory: ClaudeQueryFactory): ClaudeAgentClient {
  return new ClaudeAgentClient({
    logger: createTestLogger(),
    queryFactory,
    resolveBinary: async () => "/offline/claude",
  });
}

describe("Claude lane K cross-turn SDK and task recovery", () => {
  it("keeps one SDK query across success, failure, and recovery turns", async () => {
    const scripts = [
      [assistant("first response", "61"), result("success", "first response")],
      [result("error_during_execution", "second turn failed")],
      [assistant("recovered response", "63"), result("success", "recovered response")],
    ];
    let query: CrossTurnQuery | undefined;
    let factoryCalls = 0;
    const session = await createClient(({ prompt }) => {
      factoryCalls += 1;
      query = new CrossTurnQuery(prompt, scripts);
      return query;
    }).createSession({ provider: "claude", cwd: CWD, model: "opus" });

    const first = await collectSessionTurnEvents(session, "first prompt");
    const second = await collectSessionTurnEvents(session, "second prompt");
    const third = await collectSessionTurnEvents(session, "third prompt");

    expect(first.at(-1)).toEqual(expect.objectContaining({ type: "turn_completed" }));
    expect(second.at(-1)).toEqual(
      expect.objectContaining({ type: "turn_failed", error: "second turn failed" }),
    );
    expect(third).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "timeline",
          item: {
            type: "assistant_message",
            text: "recovered response",
            messageId: `${SESSION_ID}-63`,
          },
        }),
        expect.objectContaining({ type: "turn_completed" }),
      ]),
    );
    expect(factoryCalls).toBe(1);
    await session.close();
    expect(query?.closeCalls).toBe(1);
  });

  it("routes task aliases and corrects a canceled foreground task with a later terminal notice", () => {
    const source = new ClaudeTaskProtocolSource({
      getToolInput: () => ({ name: "worker", subagent_type: "Explore", description: "Search" }),
    });
    const started = {
      type: "system",
      subtype: "task_started",
      task_id: "task-cross-turn",
      tool_use_id: "tool-cross-turn",
      description: "Search",
      subagent_type: "Explore",
      task_type: "local_agent",
      is_backgrounded: false,
      uuid: "00000000-0000-0000-0000-000000000071",
      session_id: SESSION_ID,
    } satisfies SDKMessage;
    expect(source.observe(started)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "declared", id: "tool-cross-turn" }),
      ]),
    );

    expect(source.cancelRunningForegroundTasks()).toEqual([
      { kind: "status", id: "tool-cross-turn", status: "canceled" },
    ]);
    const notification = {
      type: "system",
      subtype: "task_notification",
      task_id: "task-cross-turn",
      tool_use_id: "tool-cross-turn",
      status: "completed",
      output_file: "/tmp/offline-result.txt",
      summary: "Search complete",
      usage: { total_tokens: 44, tool_uses: 2, duration_ms: 12 },
      uuid: "00000000-0000-0000-0000-000000000072",
      session_id: SESSION_ID,
    } satisfies SDKMessage;
    expect(source.observe(notification)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "status", id: "tool-cross-turn", status: "completed" }),
      ]),
    );
    expect(source.isDeclaredTask("task-cross-turn")).toBe(true);
    source.reset();
    expect(source.isDeclaredTask("task-cross-turn")).toBe(false);
  });
});
