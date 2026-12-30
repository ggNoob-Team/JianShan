import { createTempDir, removeTempDir } from "../../../../test-utils/temp-dir.js";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import type { AgentStreamEvent } from "../../agent-sdk-types.js";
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
class OfflineOmpSession implements OmpRuntimeSession {
  readonly environment = { PASEO_OFFLINE: "true" };
  readonly state: OmpSessionState;
  private readonly offlineModel: OmpModel = {
    provider: "openai",
    id: "offline-model",
    name: "Offline model",
    input: ["text"],
  };
  readonly extensionUiResponses: Array<{
    id: string;
    response: { value?: string; confirmed?: boolean; cancelled?: boolean };
  }> = [];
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
    id: string,
    response: { value?: string; confirmed?: boolean; cancelled?: boolean },
  ): void {
    this.extensionUiResponses.push({ id, response });
  }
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

function config(cwd: string) {
  return { provider: "omp", cwd, mcpServers: {}, providerOptions: {}, featureValues: {} };
}

describe("OMP agent transaction and recovery lane O70i", () => {
  test("fails one prompt, retries successfully, and closes the runtime", async () => {
    const root = await createTempDir("omp-lane-o70i-retry-");
    try {
      const runtime = new OfflineOmpRuntime();
      const session = await new OmpAgentClient({
        logger: createTestLogger(),
        runtime,
      }).createSession(config(root));
      const runtimeSession = runtime.sessions[0];
      if (!runtimeSession) throw new Error("Expected runtime session");
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));

      const failed = session.run("first");
      await runtimeSession.waitForPrompt();
      runtimeSession.emit({ type: "turn_start" });
      runtimeSession.emit({
        type: "agent_end",
        messages: [
          { role: "assistant", content: [], stopReason: "error", errorMessage: "offline failure" },
        ],
      });
      await expect(failed).rejects.toThrow("offline failure");

      const recovered = session.run("second");
      runtimeSession.emit({ type: "turn_start" });
      emitAssistant(runtimeSession, "recovered", "assistant-2");
      runtimeSession.emit({ type: "agent_end", messages: [{ role: "assistant", content: [] }] });
      await expect(recovered).resolves.toMatchObject({
        finalText: "recovered",
        timeline: [{ type: "assistant_message", text: "recovered" }],
      });
      expect(events.filter((event) => event.type === "turn_failed")).toHaveLength(1);
      expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(1);
      await session.close();
      expect(runtimeSession.closed).toBe(true);
    } finally {
      await removeTempDir(root);
    }
  });

  test("interrupts an active turn with a typed abort and preserves persistence metadata", async () => {
    const root = await createTempDir("omp-lane-o70i-interrupt-");
    try {
      const runtime = new OfflineOmpRuntime();
      const session = await new OmpAgentClient({
        logger: createTestLogger(),
        runtime,
      }).createSession(config(root));
      const runtimeSession = runtime.sessions[0];
      if (!runtimeSession) throw new Error("Expected runtime session");
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      const running = session.run("stop");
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
      expect(session.describePersistence()).toMatchObject({
        provider: "omp",
        nativeHandle: path.join(root, "offline-session.jsonl"),
      });
      await session.close();
    } finally {
      await removeTempDir(root);
    }
  });

  test("maps an extension permission request and sends its response through the runtime", async () => {
    const root = await createTempDir("omp-lane-o70i-permission-");
    try {
      const runtime = new OfflineOmpRuntime();
      const session = await new OmpAgentClient({
        logger: createTestLogger(),
        runtime,
      }).createSession(config(root));
      const runtimeSession = runtime.sessions[0];
      if (!runtimeSession) throw new Error("Expected runtime session");
      const events: AgentStreamEvent[] = [];
      session.subscribe((event) => events.push(event));
      runtimeSession.emit({
        type: "extension_ui_request",
        id: "ui-1",
        method: "confirm",
        title: "Allow change?",
        message: "Apply offline edit?",
      });

      const requested = events.find((event) => event.type === "permission_requested");
      expect(requested).toMatchObject({
        type: "permission_requested",
        request: { id: "ui-1", kind: "question", title: "Allow change?\n\nApply offline edit?" },
      });
      if (requested?.type !== "permission_requested")
        throw new Error("Expected permission request");
      await session.respondToPermission(requested.request.id, {
        behavior: "allow",
        updatedInput: { answers: { Response: "Yes" } },
      });
      expect(runtimeSession.extensionUiResponses).toEqual([
        { id: "ui-1", response: { confirmed: true } },
      ]);
      expect(events).toContainEqual(
        expect.objectContaining({ type: "permission_resolved", requestId: "ui-1" }),
      );
      await session.close();
    } finally {
      await removeTempDir(root);
    }
  });
});
