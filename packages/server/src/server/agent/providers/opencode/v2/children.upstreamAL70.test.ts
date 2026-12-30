import type { SessionInfo, SessionMessageInfo } from "@opencode/client";
import { expect, test } from "vitest";

import type { AgentStreamEvent } from "../../../agent-sdk-types.js";
import { OpenCodeHttpError } from "../http-error.js";
import type { V2Api } from "./api.js";
import { SessionChildren } from "./children.js";

type MessagePage = Awaited<ReturnType<V2Api["message"]["list"]>>;
type SessionListPage = Awaited<ReturnType<V2Api["session"]["list"]>>;

interface MemoryState {
  sessions: Map<string, SessionInfo>;
  messages: Map<string, SessionMessageInfo[]>;
  active: Awaited<ReturnType<V2Api["session"]["active"]>>;
  messageCalls: number;
  adoptions: string[];
}

function notImplemented(): Promise<never> {
  throw new Error("Unexpected OpenCode API call in children test");
}

async function* noEvents(): AsyncGenerator<never> {}

function createMemoryApi(state: MemoryState): V2Api {
  return {
    server: { info: notImplemented },
    shell: { list: notImplemented, remove: notImplemented },
    session: {
      create: notImplemented,
      get: async ({ sessionID }) => {
        const info = state.sessions.get(sessionID);
        if (!info) throw { _tag: "SessionNotFoundError", sessionID };
        return info;
      },
      list: async (input): Promise<SessionListPage> => ({
        data: [...state.sessions.values()].filter((info) => info.parentID === input?.parentID),
        cursor: {},
      }),
      active: async () => state.active,
      remove: notImplemented,
      switchAgent: notImplemented,
      switchModel: notImplemented,
      environment: notImplemented,
      instructions: {
        entry: { list: notImplemented, put: notImplemented, remove: notImplemented },
      },
      prompt: notImplemented,
      command: notImplemented,
      compact: notImplemented,
      interrupt: notImplemented,
      revert: { stage: notImplemented, clear: notImplemented, commit: notImplemented },
      inbox: { list: notImplemented },
      form: { list: async () => [], reply: notImplemented, cancel: notImplemented },
    },
    plugin: { list: notImplemented },
    model: { list: notImplemented, default: notImplemented },
    provider: { list: notImplemented },
    agent: { list: notImplemented },
    command: { list: notImplemented },
    skill: { list: notImplemented },
    message: {
      list: async ({ sessionID }): Promise<MessagePage> => {
        state.messageCalls += 1;
        return { data: state.messages.get(sessionID) ?? [], cursor: {} };
      },
    },
    mcp: { add: notImplemented, list: notImplemented },
    permission: { list: async () => [], reply: notImplemented },
    event: { subscribe: noEvents },
  };
}

function session(id: string, parentID: string | undefined, updated = 2): SessionInfo {
  return {
    id,
    projectID: "project",
    parentID,
    location: { directory: "/tmp/project" },
    agent: "worker",
    model: { providerID: "test", id: "worker-model", variant: "fast" },
    tokens: { input: 3, output: 2, reasoning: 1, cache: { read: 4, write: 5 } },
    cost: 0,
    time: { created: 1, updated },
    outcome: "succeeded",
  };
}

function childMessages(id: string): SessionMessageInfo[] {
  return [
    { id: `${id}-user`, type: "user", text: "Inspect the project", time: { created: 1 } },
    {
      id: `${id}-assistant`,
      type: "assistant",
      agent: "worker",
      model: { providerID: "test", id: "worker-model" },
      time: { created: 2, completed: 3 },
      content: [{ type: "text", text: "The project is ready." }],
    },
  ];
}

function createChildren(state: MemoryState, events: AgentStreamEvent[]) {
  const api = createMemoryApi(state);
  const children = new SessionChildren({
    client: () => api,
    id: "root",
    emit: (event) => events.push(event),
    reconcilePermissions: async () => {},
    adoptChild: async (id) => {
      state.adoptions.push(id);
    },
  });
  return { api, children };
}

function upserts(events: AgentStreamEvent[]) {
  return events.flatMap((event) =>
    event.type === "provider_subagent" && event.event.type === "upsert" ? [event.event] : [],
  );
}

function timelines(events: AgentStreamEvent[]) {
  return events.flatMap((event) =>
    event.type === "provider_subagent" && event.event.type === "timeline" ? [event.event] : [],
  );
}

test("associates children and grandchildren with the correct parent subagent", async () => {
  const state: MemoryState = {
    sessions: new Map([
      ["child", session("child", "root")],
      ["grandchild", session("grandchild", "child")],
    ]),
    messages: new Map([
      ["child", childMessages("child")],
      ["grandchild", childMessages("grandchild")],
    ]),
    active: { child: { type: "running" } },
    messageCalls: 0,
    adoptions: [],
  };
  const events: AgentStreamEvent[] = [];
  const { children } = createChildren(state, events);

  await children.reconcile("root");

  expect(state.adoptions).toEqual(["child", "grandchild"]);
  expect(upserts(events)).toEqual([
    expect.objectContaining({ id: "child", parentSubagentId: null, status: "running" }),
    expect.objectContaining({ id: "grandchild", parentSubagentId: "child", status: "completed" }),
  ]);
  expect(timelines(events).map((event) => event.id)).toEqual([
    "child",
    "child",
    "grandchild",
    "grandchild",
  ]);
  children.close();
});

test("replays child history into provider-subagent timeline events", async () => {
  const state: MemoryState = {
    sessions: new Map([["child", session("child", "root")]]),
    messages: new Map([["child", childMessages("child")]]),
    active: {},
    messageCalls: 0,
    adoptions: [],
  };
  const events: AgentStreamEvent[] = [];
  const { children } = createChildren(state, events);

  await children.reconcile("root");

  expect(timelines(events).map((event) => event.item)).toEqual([
    { type: "user_message", text: "Inspect the project", messageId: "child-user" },
    { type: "assistant_message", text: "The project is ready.", messageId: "child-assistant" },
  ]);
  expect(state.messageCalls).toBe(1);
  children.close();
});

test("does not refetch unchanged settled history on a second reconcile", async () => {
  const state: MemoryState = {
    sessions: new Map([["child", session("child", "root", 7)]]),
    messages: new Map([["child", childMessages("child")]]),
    active: {},
    messageCalls: 0,
    adoptions: [],
  };
  const events: AgentStreamEvent[] = [];
  const { children } = createChildren(state, events);

  await children.reconcile("root");
  const callsAfterFirst = state.messageCalls;
  const eventsAfterFirst = events.length;
  await children.reconcile("root");

  expect(state.messageCalls).toBe(callsAfterFirst);
  expect(events).toHaveLength(eventsAfterFirst);
  expect(upserts(events)).toHaveLength(1);
  children.close();
});

test("restores adoptions while ignoring a missing worktree and removes a deleted child", async () => {
  const state: MemoryState = {
    sessions: new Map([
      ["missing-location", session("missing-location", "root")],
      ["deleted", session("deleted", "root")],
    ]),
    messages: new Map([
      ["missing-location", childMessages("missing-location")],
      ["deleted", childMessages("deleted")],
    ]),
    active: {},
    messageCalls: 0,
    adoptions: [],
  };
  const events: AgentStreamEvent[] = [];
  const api = createMemoryApi(state);
  let restoring = false;
  const attempts: string[] = [];
  const children = new SessionChildren({
    client: () => api,
    id: "root",
    emit: (event) => events.push(event),
    reconcilePermissions: async () => {},
    adoptChild: async (id) => {
      attempts.push(id);
      if (!restoring) {
        state.adoptions.push(id);
        return;
      }
      if (id === "missing-location") {
        throw new OpenCodeHttpError({
          operation: "session/adopt",
          status: 404,
          html: false,
          errorTag: "LocationNotFoundError",
        });
      }
      throw { _tag: "SessionNotFoundError", sessionID: id };
    },
  });

  await children.reconcile("root");
  restoring = true;
  attempts.length = 0;
  await children.restoreAdoptions();

  expect(attempts).toEqual(["missing-location", "deleted"]);
  expect(
    events.filter((event) => event.type === "provider_subagent" && event.event.type === "remove"),
  ).toEqual([
    { type: "provider_subagent", provider: "opencode", event: { type: "remove", id: "deleted" } },
  ]);
  children.close();
});

test("removes a child immediately when its session is deleted", async () => {
  const state: MemoryState = {
    sessions: new Map([["child", session("child", "root")]]),
    messages: new Map([["child", childMessages("child")]]),
    active: {},
    messageCalls: 0,
    adoptions: [],
  };
  const events: AgentStreamEvent[] = [];
  const { children } = createChildren(state, events);
  await children.reconcile("root");
  events.length = 0;

  children.enqueue({
    id: "deleted",
    created: 4,
    type: "session.deleted",
    durable: { aggregateID: "child", seq: 1, version: 2 },
    data: { sessionID: "child" },
  });

  expect(events).toEqual([
    { type: "provider_subagent", provider: "opencode", event: { type: "remove", id: "child" } },
  ]);
  children.close();
});

test("drops queued child work after close and does not emit late events", async () => {
  const state: MemoryState = {
    sessions: new Map([["child", session("child", "root")]]),
    messages: new Map([["child", childMessages("child")]]),
    active: {},
    messageCalls: 0,
    adoptions: [],
  };
  const events: AgentStreamEvent[] = [];
  const { children } = createChildren(state, events);
  await children.reconcile("root");
  events.length = 0;
  children.enqueue({
    id: "delta",
    created: 6,
    type: "session.text.delta",
    data: { sessionID: "child", assistantMessageID: "child-assistant", ordinal: 0, delta: " late" },
  });
  children.close();
  await new Promise((resolve) => setTimeout(resolve, 70));

  expect(events).toEqual([]);
});
