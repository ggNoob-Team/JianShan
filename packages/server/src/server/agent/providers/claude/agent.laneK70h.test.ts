import { describe, expect, it } from "vitest";
import type { CanUseTool, Query, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { ClaudeAgentClient } from "./agent.js";
import { ClaudeTaskProtocolSource } from "./subagents/live-source.js";

class PermissionQuery implements Query {
  async next(): Promise<IteratorResult<SDKMessage, void>> {
    return { done: true, value: undefined };
  }
  async return(): Promise<IteratorResult<SDKMessage, void>> {
    return { done: true, value: undefined };
  }
  async throw(error?: unknown): Promise<IteratorResult<SDKMessage, void>> {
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
  close(): void {}
}

describe("Claude lane K permission and live-subagent flows", () => {
  it("aborts an SDK permission request, emits one denial resolution, and clears pending state", async () => {
    let canUseTool: CanUseTool | undefined;
    const query = new PermissionQuery();
    const session = await new ClaudeAgentClient({
      logger: createTestLogger(),
      resolveBinary: async () => "/offline/claude",
      queryFactory: ({ options }) => {
        canUseTool = options.canUseTool;
        return query;
      },
    }).createSession({ provider: "claude", cwd: "/tmp/claude-lanek70h", modeId: "default" });
    const events: Array<{ type: string; [key: string]: unknown }> = [];
    session.subscribe((event) => events.push(event));

    await session.startTurn("run the permission-gated tool");
    const callback = canUseTool ?? (() => Promise.reject(new Error("permission callback missing")));
    const abort = new AbortController();
    const pending = callback(
      "Bash",
      { command: "printf offline" },
      {
        signal: abort.signal,
        toolUseID: "permission-lane-k70h",
        requestId: "permission-request-lane-k70h",
      },
    );
    abort.abort();

    await expect(pending).rejects.toThrow("Permission request aborted");
    expect(events.filter((event) => event.type === "permission_resolved")).toEqual([
      expect.objectContaining({
        type: "permission_resolved",
        provider: "claude",
        resolution: { behavior: "deny", message: "Permission request canceled" },
      }),
    ]);
    expect(session.getPendingPermissions()).toEqual([]);
    await session.close();
  });

  it("tracks task protocol aliases, usage, background survival, cancellation, and process failure", () => {
    const source = new ClaudeTaskProtocolSource({
      getToolInput: () => ({
        name: "researcher",
        subagent_type: "Explore",
        description: "Inspect repo",
      }),
    });
    const started = {
      type: "system",
      subtype: "task_started",
      task_id: "task-1",
      tool_use_id: "tool-1",
      description: "Inspect repo",
      subagent_type: "Explore",
      task_type: "local_agent",
      is_backgrounded: false,
      uuid: "00000000-0000-0000-0000-000000000031",
      session_id: "lane-k70h-session",
    } satisfies SDKMessage;
    expect(source.observe(started)).toEqual([
      {
        kind: "declared",
        id: "tool-1",
        toolCallId: "tool-1",
        title: "researcher",
        description: "Inspect repo",
      },
    ]);
    expect(source.isActive).toBe(true);
    expect(source.isDeclaredTask("task-1")).toBe(true);
    expect(source.resolveTaskOwner("task-1")).toBeUndefined();

    const progress = {
      type: "system",
      subtype: "task_progress",
      task_id: "task-1",
      description: "Inspect repo",
      usage: { total_tokens: 120, tool_uses: 3, duration_ms: 40 },
      uuid: "00000000-0000-0000-0000-000000000032",
      session_id: "lane-k70g-session",
    } satisfies SDKMessage;
    expect(source.observe(progress)).toEqual([
      {
        kind: "subtitle",
        id: "tool-1",
        subtitle: "researcher · 120 tokens",
      },
    ]);

    const update = {
      type: "system",
      subtype: "task_updated",
      task_id: "task-1",
      patch: { status: "running", is_backgrounded: true },
      uuid: "00000000-0000-0000-0000-000000000033",
      session_id: "lane-k70g-session",
    } satisfies SDKMessage;
    expect(source.observe(update)).toEqual([]);
    expect(source.cancelRunningForegroundTasks()).toEqual([]);
    expect(source.failRunningTasks()).toEqual([{ kind: "status", id: "tool-1", status: "failed" }]);

    source.reset();
    expect(source.isActive).toBe(false);
    expect(source.isDeclaredTask("task-1")).toBe(false);
  });
});
