import type {
  OpenCodeEvent,
  SessionInfo,
  SessionInboxUser,
  SessionMessageInfo,
} from "@opencode/client";
import { describe, expect, it } from "vitest";

import { createTestLogger } from "../../../../../test-utils/test-logger.js";
import type { AgentStreamEvent } from "../../../agent-sdk-types.js";
import { OpenCodeV2AgentClient } from "./agent.js";
import type { V2Api } from "./api.js";
import type { V2Connection } from "./runtime.js";

function failOperation(): never {
  throw new Error("Unexpected operation in upstream OpenCode boundary");
}

interface Boundary {
  api: V2Api;
  connection: V2Connection;
  info: SessionInfo;
  prompts: string[];
  events: OpenCodeEvent[];
  push(event: OpenCodeEvent): void;
  finish(outcome: "succeeded" | "failed"): void;
}

function createBoundary(): Boundary {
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
  const prompts: string[] = [];
  const events: OpenCodeEvent[] = [];
  const queue: OpenCodeEvent[] = [];
  const waiters: Array<(result: IteratorResult<OpenCodeEvent>) => void> = [];
  let sequence = 0;
  const history: SessionMessageInfo[] = [];
  const push = (event: OpenCodeEvent) => {
    events.push(event);
    const waiter = waiters.shift();
    if (waiter) waiter({ done: false, value: event });
    else queue.push(event);
  };
  const finish = (outcome: "succeeded" | "failed") => {
    info.outcome = outcome;
    info.time.idle = ++sequence;
    info.time.updated = sequence;
    if (outcome === "failed") {
      history.push({
        id: `idle-${sequence}`,
        type: "idle",
        outcome: "failed",
        error: { type: "provider", message: "upstream failed" },
        time: { created: sequence },
      } as SessionMessageInfo);
    }
  };
  async function* stream(signal?: AbortSignal): AsyncGenerator<OpenCodeEvent> {
    yield { id: "connected", type: "server.connected", data: {} };
    for (;;) {
      if (signal?.aborted) return;
      const next = queue.shift();
      if (next) {
        yield next;
        continue;
      }
      const result = await new Promise<IteratorResult<OpenCodeEvent>>((resolve) => {
        waiters.push(resolve);
        signal?.addEventListener("abort", () => resolve({ done: true, value: undefined }), {
          once: true,
        });
      });
      if (result.done) return;
      yield result.value;
    }
  }
  const api: V2Api = {
    server: { info: failOperation },
    shell: { remove: failOperation, list: async () => ({ location: info.location, data: [] }) },
    plugin: {
      list: async () => ({
        location: info.location,
        data: [
          { id: "paseo", source: { type: "builtin" }, features: {}, state: { status: "active" } },
        ],
      }),
    },
    agent: { list: async () => ({ location: info.location, data: [] }) },
    model: { list: failOperation, default: failOperation },
    provider: { list: failOperation },
    command: { list: failOperation },
    skill: { list: failOperation },
    message: {
      list: async () => ({ data: [...history], cursor: {} }),
    },
    permission: { list: async () => [], reply: failOperation },
    mcp: { add: failOperation, list: async () => ({ location: info.location, data: [] }) },
    session: {
      inbox: { list: async () => [] },
      form: { list: async () => [], reply: failOperation, cancel: failOperation },
      create: async () => info,
      get: async () => info,
      list: async () => ({ data: [], cursor: {} }),
      active: async () => ({}),
      remove: async () => undefined,
      switchAgent: failOperation,
      switchModel: failOperation,
      environment: failOperation,
      instructions: { entry: { list: async () => [], put: failOperation, remove: failOperation } },
      prompt: async (input): Promise<SessionInboxUser> => {
        prompts.push(input.text);
        return {
          id: `inbox-${prompts.length}`,
          sessionID: info.id,
          time: { created: prompts.length },
          type: "user",
          payload: { text: input.text },
          delivery: "steer",
        };
      },
      interrupt: async () => ({ interrupted: true }),
      command: failOperation,
      compact: failOperation,
      revert: { stage: failOperation, clear: failOperation, commit: failOperation },
    },
    event: { subscribe: (options) => stream(options?.signal) },
  };
  const connection: V2Connection = {
    client: api,
    release: async () => undefined,
    retain: () => connection,
    releaseStopsServer: () => false,
    bindSession: async () => undefined,
    unbindSession: async () => undefined,
    refreshLocation: async () => undefined,
    exited: new Promise<Error>(() => undefined),
  };
  return { api, connection, info, prompts, events, push, finish };
}

function terminal(events: AgentStreamEvent[]): AgentStreamEvent[] {
  return events.filter(
    (event) =>
      event.type === "turn_completed" ||
      event.type === "turn_failed" ||
      event.type === "turn_canceled",
  );
}

describe("official OpenCode v2 event recovery contract", () => {
  it("reconciles an unpublished success after server.connected", async () => {
    const boundary = createBoundary();
    const client = new OpenCodeV2AgentClient({
      logger: createTestLogger(),
      runtime: { acquire: async () => boundary.connection, shutdown: async () => undefined },
    });
    const session = await client.createSession({ provider: "opencode", cwd: "/tmp/project" });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    try {
      await session.startTurn("recover success");
      await expect.poll(() => boundary.prompts, { timeout: 10_000 }).toEqual(["recover success"]);
      boundary.finish("succeeded");
      boundary.push({ id: "reconnect-success", type: "server.connected", data: {} });
      await expect
        .poll(() => terminal(events), { timeout: 2_000 })
        .toEqual([expect.objectContaining({ type: "turn_completed" })]);
      expect(events.filter((event) => event.type === "turn_failed")).toEqual([]);
    } finally {
      await session.close();
    }
  });

  it("reconciles an unpublished failure with the persisted provider error", async () => {
    const boundary = createBoundary();
    const client = new OpenCodeV2AgentClient({
      logger: createTestLogger(),
      runtime: { acquire: async () => boundary.connection, shutdown: async () => undefined },
    });
    const session = await client.createSession({ provider: "opencode", cwd: "/tmp/project" });
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    try {
      await session.startTurn("recover failure");
      await expect.poll(() => boundary.prompts, { timeout: 10_000 }).toEqual(["recover failure"]);
      boundary.finish("failed");
      boundary.push({ id: "reconnect-failure", type: "server.connected", data: {} });
      await expect
        .poll(() => terminal(events), { timeout: 2_000 })
        .toEqual([expect.objectContaining({ type: "turn_failed", error: "upstream failed" })]);
    } finally {
      await session.close();
    }
  });
});
