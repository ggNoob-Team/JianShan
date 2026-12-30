import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, test } from "vitest";

import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { createTempDir, removeTempDir } from "../../../../test-utils/temp-dir.js";
import type { AgentStreamEvent } from "../../agent-sdk-types.js";
import { readOmpHistoryTodoState, streamOmpHistory } from "./history.js";
import {
  listOmpImportableSessions as listDescriptorSessions,
  readOmpImportSessionConfig as readDescriptorConfig,
  resolveOmpSessionFile as resolveDescriptorFile,
} from "./session-descriptor.js";
import { OmpAgentClient } from "./agent.js";
import type {
  OmpAgentMessage,
  OmpModel,
  OmpPromptAck,
  OmpRpcHostToolDefinition,
  OmpRpcHostToolResult,
  OmpRpcHostToolUpdate,
  OmpRpcSlashCommand,
  OmpRuntimeEvent,
  OmpSessionState,
  OmpSessionStats,
  OmpSubagentSubscriptionLevel,
  OmpThinkingLevel,
} from "./rpc-types.js";
import type { OmpRuntime, OmpRuntimeSession } from "./runtime.js";

async function writeJsonl(file: string, entries: readonly unknown[]): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`, "utf8");
}

class OfflineOmpSession implements OmpRuntimeSession {
  readonly environment = { PASEO_OFFLINE: "true" };
  readonly state: OmpSessionState;
  private readonly offlineModel: OmpModel = {
    provider: "openai",
    id: "offline-model",
    name: "Offline model",
    input: ["text"],
  };
  readonly stats: OmpSessionStats = {
    tokens: { input: 2, output: 3, cacheRead: 0, cacheWrite: 0, total: 5 },
    cost: 0,
  };
  readonly prompts: Array<{ message: string; streamingBehavior?: "steer" | "followUp" }> = [];
  readonly aborts: number[] = [];
  readonly starts: Array<{ cwd: string; session?: string; model?: string }> = [];
  closed = false;
  private readonly listeners = new Set<(event: OmpRuntimeEvent) => void>();
  private promptResolve: (() => void) | null = null;
  private readonly promptObserved = new Promise<void>((resolve) => {
    this.promptResolve = resolve;
  });

  constructor(sessionFile: string, sessionId: string) {
    this.state = {
      model: this.offlineModel,
      thinkingLevel: "medium",
      isStreaming: false,
      isCompacting: false,
      autoCompactionEnabled: true,
      fastModeEnabled: false,
      fastModeActive: false,
      sessionFile,
      sessionId,
      messageCount: 0,
      queuedMessageCount: 0,
    };
  }

  onEvent(callback: (event: OmpRuntimeEvent) => void): () => void {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  emit(event: OmpRuntimeEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  async waitForPrompt(): Promise<void> {
    await this.promptObserved;
  }

  async prompt(input: {
    message: string;
    images?: Array<{ type: "image"; data: string; mimeType: string }>;
    streamingBehavior?: "steer" | "followUp";
  }): Promise<OmpPromptAck> {
    void input.images;
    this.prompts.push({
      message: input.message,
      ...(input.streamingBehavior ? { streamingBehavior: input.streamingBehavior } : {}),
    });
    this.promptResolve?.();
    return { agentInvoked: true };
  }

  async compact(): Promise<void> {}
  async setAutoCompaction(): Promise<void> {}
  async abort(): Promise<void> {
    this.aborts.push(1);
  }
  async getState(): Promise<OmpSessionState> {
    return this.state;
  }
  async setFastMode(enabled: boolean): Promise<{ enabled: boolean; active: boolean }> {
    this.state.fastModeEnabled = enabled;
    this.state.fastModeActive = enabled;
    return { enabled, active: enabled };
  }
  async getMessages(): Promise<OmpAgentMessage[]> {
    return [];
  }
  async getAvailableModels(): Promise<OmpModel[]> {
    return [this.offlineModel];
  }
  async setModel(): Promise<OmpModel> {
    return this.offlineModel;
  }
  async setThinkingLevel(_level: OmpThinkingLevel): Promise<void> {}
  async getSessionStats(): Promise<OmpSessionStats> {
    return this.stats;
  }
  async getCommands(): Promise<OmpRpcSlashCommand[]> {
    return [{ name: "review", description: "Review changes", input: { hint: "scope" } }];
  }
  async setSubagentSubscription(_level: OmpSubagentSubscriptionLevel): Promise<void> {}
  async setEventFilter(filter: {
    events: string[] | null;
    messageUpdates?: "delta" | "full";
  }): Promise<{ events: string[] | null; messageUpdates?: "delta" | "full" }> {
    return filter;
  }
  async setHostTools(_tools: OmpRpcHostToolDefinition[]): Promise<string[]> {
    return [];
  }
  sendHostToolResult(_result: OmpRpcHostToolResult): void {}
  sendHostToolUpdate(_update: OmpRpcHostToolUpdate): void {}
  async branch(): Promise<{ text: string }> {
    return { text: "" };
  }
  async getBranchMessages(): Promise<Array<{ entryId: string; text: string }>> {
    return [];
  }
  async steer(): Promise<void> {}
  async handoff(): Promise<void> {}
  respondToExtensionUiRequest(
    _id: string,
    _response: { value?: string; confirmed?: boolean; cancelled?: boolean },
  ): void {}
  cancelExtensionUiRequest(_id: string): void {}
  async close(): Promise<void> {
    this.closed = true;
  }
}

class OfflineOmpRuntime implements OmpRuntime {
  readonly sessions: OfflineOmpSession[] = [];

  async startSession(input: {
    cwd: string;
    session?: string;
    model?: string;
  }): Promise<OmpRuntimeSession> {
    const sessionFile = input.session ?? path.join(input.cwd, "offline-session.jsonl");
    const session = new OfflineOmpSession(sessionFile, `offline-${this.sessions.length + 1}`);
    session.starts.push(input);
    this.sessions.push(session);
    return session;
  }
}

function emitAssistant(runtime: OfflineOmpSession, text: string, responseId: string): void {
  const message: OmpAgentMessage = { role: "assistant", content: [], responseId };
  runtime.emit({ type: "message_start", message });
  runtime.emit({
    type: "message_update",
    message,
    assistantMessageEvent: { type: "text_delta", delta: text },
  });
}

test("OMP session descriptor ranks recursive files, filters cwd, and handles bad handles", async () => {
  const root = await createTempDir("omp-lane-o70f-descriptor-");
  try {
    const sessions = path.join(root, "sessions");
    const cwd = path.join(root, "workspace");
    const sessionId = "offline-session-1";
    const sessionFile = path.join(sessions, "nested", `${sessionId}.jsonl`);
    await writeJsonl(sessionFile, [
      { type: "session", id: sessionId, timestamp: "2026-12-27T00:00:00.000Z", cwd },
      {
        type: "model_change",
        id: "model",
        timestamp: "2026-12-27T00:00:01.000Z",
        model: "openai/offline",
      },
      {
        type: "message",
        id: "user",
        timestamp: "2026-12-27T00:00:02.000Z",
        message: { role: "user", content: [{ type: "text", text: "first prompt" }] },
      },
      {
        type: "title",
        id: "title",
        timestamp: "2026-12-27T00:00:03.000Z",
        title: "Offline recovery",
      },
      "not-json",
    ]);
    await writeJsonl(path.join(sessions, "other.jsonl"), [
      {
        type: "session",
        id: "other",
        timestamp: "2026-12-27T00:00:00.000Z",
        cwd: path.join(root, "other"),
      },
    ]);

    await expect(listDescriptorSessions({ sessionDir: sessions, cwd, limit: 1 })).resolves.toEqual([
      expect.objectContaining({
        providerHandleId: sessionFile,
        cwd,
        title: "Offline recovery",
        firstPromptPreview: "first prompt",
      }),
    ]);
    await expect(resolveDescriptorFile(sessionId, { sessionDir: sessions })).resolves.toBe(
      sessionFile,
    );
    await expect(readDescriptorConfig(sessionFile, { sessionDir: sessions })).resolves.toEqual({
      model: "openai/offline",
      title: "Offline recovery",
    });
    await expect(resolveDescriptorFile("missing", { sessionDir: sessions })).resolves.toBeNull();
    await expect(readDescriptorConfig("missing", { sessionDir: sessions })).resolves.toEqual({});
  } finally {
    await removeTempDir(root);
  }
});

test("OMP history replays an active chain and restores the latest todo state", async () => {
  const root = await createTempDir("omp-lane-o70f-history-");
  try {
    const file = path.join(root, "history.jsonl");
    await writeJsonl(file, [
      { type: "session", id: "root", timestamp: "2026-12-28T00:00:00.000Z" },
      {
        type: "message",
        id: "user",
        parentId: "root",
        timestamp: "2026-12-28T00:00:01.000Z",
        message: { role: "user", content: [{ type: "text", text: "restore this" }] },
      },
      {
        type: "message",
        id: "assistant",
        parentId: "user",
        timestamp: "2026-12-28T00:00:02.000Z",
        message: { role: "assistant", content: [{ type: "text", text: "restored" }] },
      },
      {
        type: "message",
        id: "tool-call",
        parentId: "assistant",
        timestamp: "2026-12-28T00:00:02.500Z",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "todo-1", name: "todo", arguments: {} }],
        },
      },
      {
        type: "message",
        id: "todo",
        parentId: "tool-call",
        timestamp: "2026-12-28T00:00:03.000Z",
        message: {
          role: "toolResult",
          toolCallId: "todo-1",
          toolName: "todo",
          details: {
            phases: [
              { name: "Tasks", tasks: [{ content: "Finish recovery", status: "in_progress" }] },
            ],
          },
        },
      },
      {
        type: "compaction",
        id: "compact",
        parentId: "todo",
        timestamp: "2026-12-28T00:00:04.000Z",
        tokensBefore: 1200,
      },
    ]);

    const events: AgentStreamEvent[] = [];
    for await (const event of streamOmpHistory({ sessionFile: file, provider: "omp" }))
      events.push(event);
    expect(events).toEqual([
      {
        type: "timeline",
        provider: "omp",
        item: { type: "user_message", text: "restore this", messageId: "user" },
        timestamp: "2026-12-28T00:00:01.000Z",
      },
      {
        type: "timeline",
        provider: "omp",
        item: { type: "assistant_message", text: "restored", messageId: "omp-history-assistant-1" },
        timestamp: "2026-12-28T00:00:02.000Z",
      },
      {
        type: "timeline",
        provider: "omp",
        item: { type: "compaction", status: "completed", preTokens: 1200 },
        timestamp: "2026-12-28T00:00:04.000Z",
      },
      { type: "turn_completed", provider: "omp", metrics: [{ label: "Steps", value: "2" }] },
    ]);
    await expect(readOmpHistoryTodoState(file)).resolves.toMatchObject({ type: "todo" });
    await expect(readOmpHistoryTodoState(path.join(root, "missing.jsonl"))).resolves.toBeNull();
  } finally {
    await removeTempDir(root);
  }
});

describe("OMP offline agent recovery", () => {
  test("streams events, fails one turn, then recovers on the next turn", async () => {
    const root = await createTempDir("omp-lane-o70f-agent-");
    try {
      const runtime = new OfflineOmpRuntime();
      const client = new OmpAgentClient({ logger: createTestLogger(), runtime });
      const session = await client.createSession({ provider: "omp", cwd: root });
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      const runtimeSession = runtime.sessions[0];
      if (!runtimeSession) throw new Error("Expected offline OMP runtime session");

      const first = session.run("first attempt");
      await runtimeSession.waitForPrompt();
      runtimeSession.emit({ type: "turn_start" });
      runtimeSession.emit({
        type: "message_end",
        message: { role: "user", content: "first attempt", entryId: "user-1" },
      });
      runtimeSession.emit({
        type: "agent_end",
        messages: [
          {
            role: "assistant",
            content: [],
            stopReason: "error",
            errorMessage: "offline provider failed",
          },
        ],
      });
      await expect(first).rejects.toThrow("offline provider failed");

      const second = session.run("second attempt");
      runtimeSession.emit({ type: "turn_start" });
      runtimeSession.emit({
        type: "message_end",
        message: { role: "user", content: "second attempt", entryId: "user-2" },
      });
      emitAssistant(runtimeSession, "Recovered response", "assistant-2");
      runtimeSession.emit({
        type: "agent_end",
        messages: [{ role: "assistant", content: [] }],
      });
      await expect(second).resolves.toMatchObject({ finalText: "Recovered response" });
      expect(events.filter((event) => event.type === "turn_failed")).toHaveLength(1);
      expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(1);
      await session.close();
      expect(runtimeSession.closed).toBe(true);
    } finally {
      await removeTempDir(root);
    }
  });

  test("interrupts an active turn and records a resumable native session handle", async () => {
    const root = await createTempDir("omp-lane-o70f-interrupt-");
    try {
      const runtime = new OfflineOmpRuntime();
      const client = new OmpAgentClient({ logger: createTestLogger(), runtime });
      const session = await client.createSession({ provider: "omp", cwd: root });
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      const runtimeSession = runtime.sessions[0];
      if (!runtimeSession) throw new Error("Expected offline OMP runtime session");
      const running = session.run("stop this");
      await runtimeSession.waitForPrompt();
      await session.interrupt();
      expect(runtimeSession.aborts).toEqual([1]);
      await expect(running).resolves.toMatchObject({
        sessionId: session.id,
        finalText: "",
        timeline: [],
      });
      expect(events).toContainEqual(
        expect.objectContaining({ type: "turn_canceled", reason: "interrupted" }),
      );

      const handle = session.describePersistence();
      expect(handle).toMatchObject({
        provider: "omp",
        nativeHandle: path.join(root, "offline-session.jsonl"),
      });
      await session.close();
    } finally {
      await removeTempDir(root);
    }
  });
});
