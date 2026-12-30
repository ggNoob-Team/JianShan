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
    permission: { list: async () => [], reply: unexpected },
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
      environment: unexpected,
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

describe("OpenCode v2 public session behavior", () => {
  it("initializes, runs, reads history, exposes persistence, and cleans up", async () => {
    const fixture = createFixture();
    const session = createSession(fixture);
    const events: AgentStreamEvent[] = [];
    await session.initialize();
    const unsubscribe = session.subscribe((event) => events.push(event));

    expect(session.provider).toBe("opencode");
    expect(session.id).toBe("session");
    expect(await session.getRuntimeInfo()).toEqual({
      provider: "opencode",
      sessionId: "session",
      model: null,
      modeId: "build",
      thinkingOptionId: null,
    });

    const result = await session.run("hello");
    expect(result).toMatchObject({ sessionId: "session", finalText: "done" });
    expect(fixture.prompts).toEqual(["hello"]);
    expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(1);

    const streamedHistory: AgentStreamEvent[] = [];
    for await (const event of session.streamHistory()) streamedHistory.push(event);
    expect(streamedHistory).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "timeline",
          item: expect.objectContaining({ type: "assistant_message", text: "done" }),
        }),
      ]),
    );
    expect(session.describePersistence()).toMatchObject({
      provider: "opencode",
      sessionId: "session",
      nativeHandle: "session",
      metadata: { provider: "opencode", cwd: "/tmp/project", title: "Lane session" },
    });

    unsubscribe();
    await session.close();
    await session.close();
    expect(fixture.removed).toBe(1);
    expect(fixture.releases).toBe(1);
  });

  it("changes mode and feature state through the typed session API", async () => {
    const fixture = createFixture();
    const session = createSession(fixture);
    const events: AgentStreamEvent[] = [];
    await session.initialize();
    session.subscribe((event) => events.push(event));
    try {
      expect(await session.getAvailableModes()).toEqual([]);
      await session.setMode("plan");
      expect(await session.getCurrentMode()).toBe("plan");
      expect(events).toContainEqual({
        type: "mode_changed",
        provider: "opencode",
        currentModeId: "plan",
        availableModes: [],
      });
      await expect(session.setThinkingOption("high")).rejects.toThrow(
        "Select an OpenCode model before changing its variant",
      );
    } finally {
      await session.close();
    }
  });
});
