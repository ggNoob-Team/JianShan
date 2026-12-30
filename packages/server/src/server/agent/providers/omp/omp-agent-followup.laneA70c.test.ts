import { expect, test } from "vitest";
import pino from "pino";

import type { AgentStreamEvent } from "../../agent-sdk-types.js";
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
import { OmpAgentClient } from "./agent.js";
import type { OmpRuntime, OmpRuntimeSession } from "./runtime.js";

class LaneOmpSession implements OmpRuntimeSession {
  readonly environment: Record<string, string> = { PASEO_LANE: "A70c" };
  readonly prompts: Array<{
    message: string;
    images: number;
    streamingBehavior?: "steer" | "followUp";
  }> = [];
  readonly hostToolResults: OmpRpcHostToolResult[] = [];
  readonly hostToolUpdates: OmpRpcHostToolUpdate[] = [];
  readonly canceledExtensionUiRequests: string[] = [];
  readonly extensionUiResponses: Array<{
    id: string;
    response: { value?: string; confirmed?: boolean; cancelled?: boolean };
  }> = [];
  readonly setSubagentSubscriptionRequests: OmpSubagentSubscriptionLevel[] = [];
  readonly setModelRequests: Array<{ provider: string; modelId: string }> = [];
  readonly setThinkingLevelRequests: OmpThinkingLevel[] = [];
  readonly state: OmpSessionState = {
    model: null,
    thinkingLevel: "medium",
    isStreaming: false,
    isCompacting: false,
    autoCompactionEnabled: true,
    fastModeEnabled: false,
    fastModeActive: false,
    sessionFile: "/tmp/lane-a70c-session.jsonl",
    sessionId: "lane-a70c-session",
    messageCount: 0,
    queuedMessageCount: 0,
  };
  readonly stats: OmpSessionStats = {
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    cost: 0,
  };
  readonly models: OmpModel[] = [];
  readonly messages: OmpAgentMessage[] = [];
  readonly commands: OmpRpcSlashCommand[] = [];
  closed = false;

  private readonly subscribers = new Set<(event: OmpRuntimeEvent) => void>();
  private promptResolve: (() => void) | null = null;
  private readonly stateReports: OmpSessionState[] = [];
  private readonly promptObserved = new Promise<void>((resolve) => {
    this.promptResolve = resolve;
  });

  onEvent(callback: (event: OmpRuntimeEvent) => void): () => void {
    this.subscribers.add(callback);
    return () => this.subscribers.delete(callback);
  }

  async waitForPrompt(): Promise<void> {
    await this.promptObserved;
  }

  queueStateReports(...states: OmpSessionState[]): void {
    this.stateReports.push(...states);
  }

  emit(event: OmpRuntimeEvent): void {
    for (const subscriber of this.subscribers) subscriber(event);
  }

  async prompt(input: {
    message: string;
    images?: Array<{ type: "image"; data: string; mimeType: string }>;
    streamingBehavior?: "steer" | "followUp";
  }): Promise<OmpPromptAck> {
    this.prompts.push({
      message: input.message,
      images: input.images?.length ?? 0,
      ...(input.streamingBehavior ? { streamingBehavior: input.streamingBehavior } : {}),
    });
    this.promptResolve?.();
    return { agentInvoked: true };
  }

  async compact(): Promise<void> {}
  async setAutoCompaction(): Promise<void> {}
  async abort(): Promise<void> {}
  async getState(): Promise<OmpSessionState> {
    return this.stateReports.shift() ?? this.state;
  }
  async setFastMode(enabled: boolean): Promise<{ enabled: boolean; active: boolean }> {
    this.state.fastModeEnabled = enabled;
    this.state.fastModeActive = enabled;
    return { enabled, active: enabled };
  }
  async getMessages(): Promise<OmpAgentMessage[]> {
    return [...this.messages];
  }
  async getAvailableModels(): Promise<OmpModel[]> {
    return [...this.models];
  }
  async setModel(provider: string, modelId: string): Promise<OmpModel> {
    this.setModelRequests.push({ provider, modelId });
    throw new Error("No offline model catalog was configured");
  }
  async setThinkingLevel(level: OmpThinkingLevel): Promise<void> {
    this.setThinkingLevelRequests.push(level);
  }
  async getSessionStats(): Promise<OmpSessionStats> {
    return this.stats;
  }
  async getCommands(): Promise<OmpRpcSlashCommand[]> {
    return [...this.commands];
  }
  async setEventFilter(filter: {
    events: string[] | null;
    messageUpdates?: "delta" | "full";
  }): Promise<{ events: string[] | null; messageUpdates?: "delta" | "full" }> {
    return filter;
  }
  async setSubagentSubscription(level: OmpSubagentSubscriptionLevel): Promise<void> {
    this.setSubagentSubscriptionRequests.push(level);
  }
  async setHostTools(_tools: OmpRpcHostToolDefinition[]): Promise<string[]> {
    return [];
  }
  sendHostToolResult(result: OmpRpcHostToolResult): void {
    this.hostToolResults.push(result);
  }
  sendHostToolUpdate(update: OmpRpcHostToolUpdate): void {
    this.hostToolUpdates.push(update);
  }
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
  cancelExtensionUiRequest(id: string): void {
    this.canceledExtensionUiRequests.push(id);
  }
  async close(): Promise<void> {
    this.closed = true;
  }
}

class LaneOmpRuntime implements OmpRuntime {
  readonly session = new LaneOmpSession();

  async startSession(): Promise<OmpRuntimeSession> {
    return this.session;
  }
}

function createClient(runtime: LaneOmpRuntime): OmpAgentClient {
  return new OmpAgentClient({ logger: pino({ level: "silent" }), runtime });
}

function emitAssistantText(runtime: LaneOmpRuntime, text: string, responseId: string): void {
  const message: OmpAgentMessage = { role: "assistant", content: [], responseId };
  runtime.session.emit({ type: "message_start", message });
  runtime.session.emit({
    type: "message_update",
    message,
    assistantMessageEvent: { type: "text_delta", delta: text },
  });
}

function emitTurnEnd(runtime: LaneOmpRuntime, message: OmpAgentMessage): void {
  runtime.session.emit({ type: "agent_end", messages: [message] });
}

test("OMP completes one streamed turn after repeated provider state transitions", async () => {
  const runtime = new LaneOmpRuntime();
  const session = await createClient(runtime).createSession({
    provider: "omp",
    cwd: "/tmp/lane-a70c-project",
  });
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));
  runtime.session.queueStateReports(
    { ...runtime.session.state, isStreaming: true },
    { ...runtime.session.state, isStreaming: true, isCompacting: true },
    { ...runtime.session.state, isStreaming: false, isCompacting: false },
  );

  const completion = session.run("summarize the change");
  await runtime.session.waitForPrompt();
  runtime.session.emit({ type: "turn_start" });
  runtime.session.emit({
    type: "message_end",
    message: { role: "user", content: "summarize the change", entryId: "user-1" },
  });
  emitAssistantText(runtime, "Summary", "omp-assistant-1");
  emitTurnEnd(runtime, { role: "assistant", content: [] });

  await expect(completion).resolves.toMatchObject({
    sessionId: "lane-a70c-session",
    finalText: "Summary",
    timeline: [
      { type: "user_message", text: "summarize the change", messageId: "user-1" },
      { type: "assistant_message", text: "Summary", messageId: "omp-assistant-1" },
    ],
  });
  expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(1);
  expect(runtime.session.prompts).toEqual([{ message: "summarize the change", images: 0 }]);
  await session.close();
});

test("OMP maps a failed streamed turn and remains usable for a following turn", async () => {
  const runtime = new LaneOmpRuntime();
  const session = await createClient(runtime).createSession({
    provider: "omp",
    cwd: "/tmp/lane-a70c-project",
  });
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));

  const failed = session.run("first attempt");
  await runtime.session.waitForPrompt();
  runtime.session.emit({ type: "turn_start" });
  runtime.session.emit({
    type: "message_end",
    message: { role: "user", content: "first attempt", entryId: "user-failed" },
  });
  emitTurnEnd(runtime, {
    role: "assistant",
    content: [],
    stopReason: "error",
    errorMessage: "provider disconnected",
  });

  await expect(failed).rejects.toThrow("provider disconnected");

  const recovered = session.run("second attempt");
  runtime.session.emit({ type: "turn_start" });
  runtime.session.emit({
    type: "message_end",
    message: { role: "user", content: "second attempt", entryId: "user-recovered" },
  });
  emitAssistantText(runtime, "Recovered", "omp-assistant-2");
  emitTurnEnd(runtime, { role: "assistant", content: [] });

  await expect(recovered).resolves.toMatchObject({
    finalText: "Recovered",
    timeline: [
      { type: "user_message", text: "second attempt", messageId: "user-recovered" },
      { type: "assistant_message", text: "Recovered", messageId: "omp-assistant-2" },
    ],
  });
  expect(events.filter((event) => event.type === "turn_failed")).toHaveLength(1);
  expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(1);
  await session.close();
});
