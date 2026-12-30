import type { OpenCodeEvent, SessionInfo, SessionMessageInfo } from "@opencode/client";
import { expect, test } from "vitest";

import { createTestLogger } from "../../../../../test-utils/test-logger.js";
import { OpenCodeV2Session } from "./session.js";
import type { V2Api } from "./api.js";
import type { V2Connection } from "./runtime.js";

function unexpected(): never {
  throw new Error("Unexpected OpenCode API call in session wave233 test");
}

function makeSession() {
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
  const events: OpenCodeEvent[] = [];
  const waiters: Array<(result: IteratorResult<OpenCodeEvent>) => void> = [];
  type InstructionPut = Parameters<V2Api["session"]["instructions"]["entry"]["put"]>[0];
  const instructions: InstructionPut[] = [];
  const environments: Array<{ sessionID: string; variables: Record<string, string> }> = [];
  const permissions = [
    { id: "request-1", sessionID: "session", action: "shell", resources: ["pwd"] },
  ];
  const permissionReplies: unknown[] = [];
  const revertStages: unknown[] = [];
  let removed = 0;
  const push = (event: OpenCodeEvent) => {
    const waiter = waiters.shift();
    if (waiter) waiter({ done: false, value: event });
    else events.push(event);
  };
  async function* subscribe(signal?: AbortSignal): AsyncGenerator<OpenCodeEvent> {
    yield { id: "connected", type: "server.connected", data: {} };
    if (signal?.aborted) return;
    for (;;) {
      const event = events.shift();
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
  const api = {
    server: { info: unexpected },
    shell: { list: async () => ({ location: info.location, data: [] }), remove: unexpected },
    plugin: {
      list: async () => ({
        location: info.location,
        data: [
          { id: "paseo", source: { type: "builtin" }, features: {}, state: { status: "active" } },
        ],
      }),
    },
    agent: { list: async () => ({ location: info.location, data: [] }) },
    model: { list: unexpected, default: unexpected },
    provider: { list: unexpected },
    command: { list: unexpected },
    skill: { list: unexpected },
    message: { list: async () => ({ data: [...history], cursor: {} }) },
    mcp: { add: unexpected, list: async () => ({ location: info.location, data: [] }) },
    permission: {
      list: async () => permissions,
      reply: async (input: Parameters<V2Api["permission"]["reply"]>[0]) => {
        permissionReplies.push(input);
      },
    },
    event: { subscribe: (options) => subscribe(options?.signal) },
    session: {
      create: unexpected,
      get: async () => info,
      list: async () => ({ data: [], cursor: {} }),
      active: async () => ({}),
      remove: async () => {
        removed += 1;
      },
      switchAgent: async ({ agent }: { agent: string }) => {
        info.agent = agent;
      },
      switchModel: unexpected,
      environment: async (input: { sessionID: string; variables: Record<string, string> }) => {
        environments.push(input);
      },
      instructions: {
        entry: {
          list: async () => [...instructions],
          put: async (input: Parameters<V2Api["session"]["instructions"]["entry"]["put"]>[0]) => {
            instructions.push(input);
          },
          remove: async ({ key }: { key: string }) => {
            const index = instructions.findIndex((entry) => entry.key === key);
            if (index >= 0) instructions.splice(index, 1);
          },
        },
      },
      prompt: async (input: { text: string }) => {
        history.push({
          id: "assistant",
          type: "assistant",
          agent: "build",
          model: { providerID: "test", id: "model" },
          time: { created: 2, completed: 3 },
          content: [{ type: "text", text: "done" }],
        });
        push({
          id: "started",
          created: 2,
          type: "session.execution.started",
          durable: { aggregateID: "session", seq: 1, version: 1 },
          data: { sessionID: "session" },
        });
        push({
          id: "succeeded",
          created: 3,
          type: "session.execution.succeeded",
          durable: { aggregateID: "session", seq: 2, version: 1 },
          data: { sessionID: "session" },
        });
        return {
          id: "inbox",
          sessionID: "session",
          time: { created: 2 },
          type: "user",
          payload: { text: input.text },
          delivery: "steer",
        };
      },
      command: unexpected,
      compact: unexpected,
      interrupt: async () => ({ interrupted: true }),
      revert: {
        stage: async (input: Parameters<V2Api["session"]["revert"]["stage"]>[0]) => {
          revertStages.push(input);
          return { messageID: input.messageID };
        },
        clear: unexpected,
        commit: async () => {
          revertStages.push("commit");
        },
      },
      inbox: { list: async () => [] },
      form: { list: async () => [], reply: unexpected, cancel: unexpected },
    },
  } satisfies V2Api;
  const connection: V2Connection = {
    client: api,
    release: async () => {},
    retain: () => connection,
    releaseStopsServer: () => false,
    bindSession: async () => {},
    unbindSession: async () => {},
    refreshLocation: async () => {},
    exited: new Promise<Error>(() => undefined),
  };
  const session = new OpenCodeV2Session({
    connection,
    info,
    config: { provider: "opencode", cwd: "/tmp/project", systemPrompt: "Be concise" },
    logger: createTestLogger(),
    persist: false,
    requiresPaseoPlugin: false,
    environment: { PASEO_TEST: "yes" },
  });
  return {
    session,
    api,
    info,
    instructions,
    environments,
    permissionReplies,
    revertStages,
    removed,
    events,
  };
}

test("configures instructions and environment, then runs a public prompt", async () => {
  const fixture = makeSession();
  await fixture.session.initialize();
  const result = await fixture.session.run("hello");
  expect(result).toMatchObject({ sessionId: "session", finalText: "done" });
  expect(fixture.instructions).toContainEqual({
    sessionID: "session",
    key: "paseo",
    value: "Be concise",
  });
  expect(fixture.environments).toContainEqual({
    sessionID: "session",
    variables: { PASEO_TEST: "yes" },
  });
  await fixture.session.close();
});

test("resolves a permission request through the public session API", async () => {
  const fixture = makeSession();
  await fixture.session.initialize();
  await expect
    .poll(() => fixture.session.getPendingPermissions().length, { timeout: 10_000 })
    .toBe(1);
  const [request] = fixture.session.getPendingPermissions();
  if (!request) throw new Error("Expected permission request");
  await fixture.session.respondToPermission(request.id, { behavior: "deny", message: "No" });
  expect(fixture.session.getPendingPermissions()).toEqual([]);
  expect(fixture.permissionReplies).toEqual([
    { sessionID: "session", requestID: "request-1", decision: "reject", message: "No" },
  ]);
  await fixture.session.close();
});

test("reverts conversation through interrupt, stage, and commit", async () => {
  const fixture = makeSession();
  await fixture.session.initialize();
  await expect(fixture.session.revertConversation({ messageId: "user-1" })).resolves.toEqual({
    kind: "at_target",
  });
  expect(fixture.revertStages).toEqual([
    { sessionID: "session", messageID: "user-1", files: false },
    "commit",
  ]);
  await fixture.session.close();
});

test("returns a stable persistence handle and removes an ephemeral session once", async () => {
  const fixture = makeSession();
  await fixture.session.initialize();
  expect(fixture.session.describePersistence()).toEqual({
    provider: "opencode",
    sessionId: "session",
    nativeHandle: "session",
    metadata: { provider: "opencode", cwd: "/tmp/project", systemPrompt: "Be concise" },
  });
  await fixture.session.close();
  await fixture.session.close();
  expect(fixture.removed).toBe(0);
});
