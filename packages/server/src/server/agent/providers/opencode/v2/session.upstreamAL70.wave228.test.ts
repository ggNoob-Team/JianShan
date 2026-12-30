import type {
  OpenCodeEvent,
  SessionInfo,
  SessionMessageInfo,
  SessionInboxUser,
  SessionLogItem,
} from "@opencode/client";
import { describe, expect, it } from "vitest";

import { createTestLogger } from "../../../../../test-utils/test-logger.js";
import type { AgentStreamEvent } from "../../../agent-sdk-types.js";
import { OpenCodeV2Session } from "./session.js";
import type { V2Api } from "./api.js";
import type { V2Connection } from "./runtime.js";

function unexpected(): never {
  throw new Error("Unexpected OpenCode operation in lane fixture");
}

interface V2Fixture {
  api: V2Api;
  connection: V2Connection;
  info: SessionInfo;
  history: SessionMessageInfo[];
  prompts: string[];
  removed: number;
  releases: number;
  environments: Array<{ sessionID: string; variables: Record<string, string> }>;
  permissionRequests: Array<{ id: string; sessionID: string; action: string; resources: string[] }>;
  push(event: OpenCodeEvent): void;
}

function createFixture(): V2Fixture {
  const info: SessionInfo = {
    id: "session",
    projectID: "project",
    location: { directory: "/tmp/project" },
    agent: "build",
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    cost: 0,
    time: { created: 1, updated: 1 },
    outcome: "succeeded",
  };
  const history: SessionMessageInfo[] = [];
  const prompts: string[] = [];
  const executions: SessionLogItem[] = [];
  const queue: OpenCodeEvent[] = [];
  const waiters: Array<(result: IteratorResult<OpenCodeEvent>) => void> = [];
  let removed = 0;
  let releases = 0;
  const environments: Array<{ sessionID: string; variables: Record<string, string> }> = [];
  const permissionRequests: Array<{
    id: string;
    sessionID: string;
    action: string;
    resources: string[];
  }> = [];

  const push = (event: OpenCodeEvent) => {
    if (
      event.type === "session.execution.started" ||
      event.type === "session.execution.succeeded" ||
      event.type === "session.execution.failed" ||
      event.type === "session.execution.interrupted"
    ) {
      executions.push(event);
    }
    const waiter = waiters.shift();
    if (waiter) waiter({ done: false, value: event });
    else queue.push(event);
  };

  async function* eventStream(signal?: AbortSignal): AsyncGenerator<OpenCodeEvent> {
    yield { id: "connected", type: "server.connected", data: {} };
    for (;;) {
      if (signal?.aborted) return;
      const event = queue.shift();
      if (event) {
        yield event;
        continue;
      }
      const next = await new Promise<IteratorResult<OpenCodeEvent>>((resolve) => {
        waiters.push(resolve);
        signal?.addEventListener("abort", () => resolve({ done: true, value: undefined }), {
          once: true,
        });
      });
      if (next.done) return;
      yield next.value;
    }
  }

  const api: V2Api = {
    server: { info: unexpected },
    shell: { remove: unexpected, list: async () => ({ location: info.location, data: [] }) },
    plugin: {
      list: async () => ({
        location: { directory: info.location.directory },
        data: [
          { id: "paseo", source: { type: "builtin" }, features: {}, state: { status: "active" } },
        ],
      }),
    },
    agent: {
      list: async () => ({ location: info.location, data: [] }),
    },
    model: { list: unexpected, default: unexpected },
    provider: { list: unexpected },
    command: { list: unexpected },
    skill: { list: unexpected },
    message: {
      list: async () => ({ data: [...history], cursor: {} }),
    },
    permission: { list: async () => permissionRequests, reply: unexpected },
    mcp: { add: unexpected, list: async () => ({ location: info.location, data: [] }) },
    session: {
      inbox: { list: async () => [] },
      form: { list: async () => [], reply: unexpected, cancel: unexpected },
      create: unexpected,
      get: async () => info,
      list: async () => ({ data: [], cursor: {} }),
      active: async () => ({}),
      remove: async () => {
        removed += 1;
      },
      switchAgent: async ({ agent }) => {
        info.agent = agent;
      },
      switchModel: unexpected,
      environment: async (input) => {
        environments.push(input);
      },
      instructions: { entry: { list: async () => [], put: unexpected, remove: unexpected } },
      prompt: async (input): Promise<SessionInboxUser> => {
        if (typeof input.text !== "string") throw new Error("fixture requires text prompt");
        prompts.push(input.text);
        const message: SessionMessageInfo = {
          id: "answer",
          type: "assistant",
          agent: "build",
          model: { providerID: "test", id: "model" },
          time: { created: 2 },
          content: [{ type: "text", text: "done" }],
        };
        history.push(message);
        info.outcome = "succeeded";
        const sequence = executions.length + 1;
        push({
          id: `started-${sequence}`,
          created: sequence,
          type: "session.execution.started",
          durable: { aggregateID: info.id, seq: sequence, version: 1 },
          data: { sessionID: info.id },
        });
        push({
          id: `succeeded-${sequence}`,
          created: sequence + 1,
          type: "session.execution.succeeded",
          durable: { aggregateID: info.id, seq: sequence + 1, version: 1 },
          data: { sessionID: info.id },
        });
        return {
          id: `inbox-${sequence}`,
          sessionID: info.id,
          time: { created: 1 },
          type: "user",
          payload: { text: prompts.at(-1) ?? "" },
          delivery: "steer",
        };
      },
      interrupt: async () => ({ interrupted: true }),
      command: unexpected,
      compact: unexpected,
      revert: { stage: unexpected, clear: unexpected, commit: unexpected },
    },
    event: { subscribe: (options) => eventStream(options?.signal) },
  };
  const connection: V2Connection = {
    client: api,
    release: async () => {
      releases += 1;
    },
    retain: () => connection,
    releaseStopsServer: () => false,
    bindSession: async () => undefined,
    unbindSession: async () => undefined,
    refreshLocation: async () => undefined,
    exited: new Promise<Error>(() => undefined),
  };
  return {
    api,
    connection,
    info,
    history,
    prompts,
    get removed() {
      return removed;
    },
    get releases() {
      return releases;
    },
    environments,
    permissionRequests,
    push,
  };
}

function createSession(fixture: V2Fixture, persist = false): OpenCodeV2Session {
  return new OpenCodeV2Session({
    connection: fixture.connection,
    info: fixture.info,
    config: { provider: "opencode", cwd: "/tmp/project", title: "Lane session" },
    logger: createTestLogger(),
    persist,
    requiresPaseoPlugin: false,
  });
}

describe("OpenCode v2 session recovery and message flow", () => {
  it("adopts a descendant with the session environment through the public session API", async () => {
    const fixture = createFixture();
    const session = new OpenCodeV2Session({
      connection: fixture.connection,
      info: fixture.info,
      config: { provider: "opencode", cwd: "/tmp/project" },
      logger: createTestLogger(),
      persist: false,
      requiresPaseoPlugin: false,
      environment: { PASEO_TEST: "active", PATH: "/offline" },
    });
    await session.initialize();
    await session.adoptDescendant("child");
    expect(fixture.environments).toContainEqual({
      sessionID: "child",
      variables: { PASEO_TEST: "active", PATH: "/offline" },
    });
    await session.close();
  });

  it("delivers only its own streamed text and reasoning updates", async () => {
    const fixture = createFixture();
    const session = createSession(fixture);
    const events: AgentStreamEvent[] = [];
    await session.initialize();
    const unsubscribe = session.subscribe((event) => events.push(event));
    fixture.push({
      id: "foreign-start",
      created: 2,
      type: "session.text.started",
      durable: { aggregateID: "session", seq: 1, version: 1 },
      data: { sessionID: "other", assistantMessageID: "foreign", ordinal: 0 },
    });
    fixture.push({
      id: "own-start",
      created: 3,
      type: "session.text.started",
      durable: { aggregateID: "session", seq: 1, version: 1 },
      data: { sessionID: "session", assistantMessageID: "assistant-1", ordinal: 0 },
    });
    fixture.push({
      id: "own-delta",
      created: 4,
      type: "session.text.delta",
      data: { sessionID: "session", assistantMessageID: "assistant-1", ordinal: 0, delta: "hello" },
    });
    fixture.push({
      id: "reasoning-start",
      created: 5,
      type: "session.reasoning.started",
      durable: { aggregateID: "session", seq: 2, version: 1 },
      data: { sessionID: "session", assistantMessageID: "assistant-1", ordinal: 0 },
    });
    fixture.push({
      id: "reasoning-delta",
      created: 6,
      type: "session.reasoning.delta",
      data: {
        sessionID: "session",
        assistantMessageID: "assistant-1",
        ordinal: 0,
        delta: "thinking",
      },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const timeline = events.filter((event) => event.type === "timeline");
    expect(timeline.map((event) => (event.type === "timeline" ? event.item : null))).toEqual([
      { type: "assistant_message", text: "hello", messageId: "assistant-1" },
      { type: "reasoning", text: "thinking" },
    ]);
    unsubscribe();
    await session.close();
  });

  it("reports a permission resolution and clears pending state through the public API", async () => {
    const fixture = createFixture();
    const session = createSession(fixture);
    const events: AgentStreamEvent[] = [];
    await session.initialize();
    session.subscribe((event) => events.push(event));
    fixture.permissionRequests.push({
      id: "request-1",
      sessionID: "session",
      action: "shell",
      resources: ["pwd"],
    });
    fixture.push({
      id: "permission",
      created: 2,
      type: "permission.asked",
      data: {
        sessionID: "session",
        id: "request-1",
        action: "shell",
        resources: ["pwd"],
        save: [],
      },
    });
    await expect.poll(() => session.getPendingPermissions().length, { timeout: 10_000 }).toBe(1);
    const requested = events.find((event) => event.type === "permission_requested");
    if (requested?.type !== "permission_requested") throw new Error("Expected permission request");
    expect(session.getPendingPermissions()).toHaveLength(1);
    fixture.api.permission.reply = async () => undefined;
    await session.respondToPermission(requested.request.id, { behavior: "deny", message: "No" });
    expect(session.getPendingPermissions()).toEqual([]);
    expect(events.at(-1)).toEqual({
      type: "permission_resolved",
      provider: "opencode",
      requestId: requested.request.id,
      resolution: { behavior: "deny", message: "No" },
    });
    await session.close();
  });

  it("rejects prompts after close without reopening the provider session", async () => {
    const fixture = createFixture();
    const session = createSession(fixture);
    await session.initialize();
    await session.close();
    await expect(session.startTurn("late prompt")).rejects.toThrow("session is closed");
    expect(fixture.prompts).toEqual([]);
  });

  it("preserves runtime info updates from its own session only", async () => {
    const fixture = createFixture();
    const session = createSession(fixture);
    await session.initialize();
    fixture.push({
      id: "foreign-usage",
      created: 2,
      type: "session.usage.updated",
      data: {
        sessionID: "other",
        cost: 9,
        tokens: { input: 9, output: 9, reasoning: 0, cache: { read: 0, write: 0 } },
      },
    });
    fixture.push({
      id: "own-usage",
      created: 3,
      type: "session.usage.updated",
      data: {
        sessionID: "session",
        cost: 0.12,
        tokens: { input: 5, output: 3, reasoning: 1, cache: { read: 2, write: 1 } },
      },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(await session.getRuntimeInfo()).toEqual({
      provider: "opencode",
      sessionId: "session",
      model: null,
      modeId: "build",
      thinkingOptionId: null,
    });
    await session.close();
  });
});
