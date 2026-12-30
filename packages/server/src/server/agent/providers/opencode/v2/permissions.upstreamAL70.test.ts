import { ClientError } from "@opencode/client";
import { expect, test } from "vitest";

import type { AgentSessionConfig, AgentStreamEvent } from "../../../agent-sdk-types.js";
import { OpenCodeHttpError } from "../http-error.js";
import type { V2Api } from "./api.js";
import { SessionPermissions } from "./permissions.js";

type PermissionRequest = Awaited<ReturnType<V2Api["permission"]["list"]>>[number];
type FormInfo = Awaited<ReturnType<V2Api["session"]["form"]["list"]>>[number];
type PermissionReply = Parameters<V2Api["permission"]["reply"]>[0];
type FormCancel = Parameters<V2Api["session"]["form"]["cancel"]>[0];

interface MemoryPermissionState {
  permissionRequests: PermissionRequest[];
  forms: FormInfo[];
  replies: PermissionReply[];
  cancellations: FormCancel[];
  replyError: Error | null;
}

function notImplemented(): Promise<never> {
  throw new Error("Unexpected OpenCode API call in permissions test");
}

async function* noEvents(): AsyncGenerator<never> {}

function createMemoryApi(state: MemoryPermissionState): V2Api {
  return {
    server: { info: notImplemented },
    shell: { list: notImplemented, remove: notImplemented },
    session: {
      create: notImplemented,
      get: notImplemented,
      list: notImplemented,
      active: notImplemented,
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
      form: {
        list: async () => state.forms,
        reply: notImplemented,
        cancel: async (input) => {
          state.cancellations.push(input);
        },
      },
    },
    plugin: { list: notImplemented },
    model: { list: notImplemented, default: notImplemented },
    provider: { list: notImplemented },
    agent: { list: notImplemented },
    command: { list: notImplemented },
    skill: { list: notImplemented },
    message: { list: notImplemented },
    mcp: { add: notImplemented, list: notImplemented },
    permission: {
      list: async () => state.permissionRequests,
      reply: async (input) => {
        if (state.replyError) throw state.replyError;
        state.replies.push(input);
      },
    },
    event: { subscribe: noEvents },
  };
}

function createPermissions(
  config: AgentSessionConfig = { provider: "opencode", cwd: "/tmp/project" },
) {
  const state: MemoryPermissionState = {
    permissionRequests: [],
    forms: [],
    replies: [],
    cancellations: [],
    replyError: null,
  };
  const api = createMemoryApi(state);
  const events: AgentStreamEvent[] = [];
  const permissions = new SessionPermissions(
    () => api,
    "session",
    config,
    (event) => events.push(event),
  );
  return { state, permissions, events };
}

function permissionEvent(
  event: AgentStreamEvent,
): Extract<AgentStreamEvent, { type: "permission_requested" | "permission_resolved" }> | null {
  return event.type === "permission_requested" || event.type === "permission_resolved"
    ? event
    : null;
}

test("deduplicates repeated permission rows and resolves a native decision only once", async () => {
  const { state, permissions, events } = createPermissions();
  state.permissionRequests = [
    { id: "approval", sessionID: "session", action: "shell", resources: ["pwd"] },
    { id: "approval", sessionID: "session", action: "shell", resources: ["pwd"] },
  ];

  await permissions.reconcile("session");
  await permissions.reconcile("session");

  expect(permissions.list()).toEqual([
    {
      id: "approval",
      provider: "opencode",
      kind: "tool",
      name: "shell",
      description: "pwd",
      actions: [
        { id: "once", label: "Allow once", behavior: "allow" },
        { id: "always", label: "Always allow", behavior: "allow" },
        { id: "reject", label: "Deny", behavior: "deny" },
      ],
    },
  ]);
  expect(permissions.isOwnedBy("approval", "session")).toBe(true);
  expect(permissions.isOwnedBy("approval", "other-session")).toBe(false);
  expect(permissions.hasPendingForSession("session")).toBe(true);
  expect(permissions.hasPendingForSession("other-session")).toBe(false);
  expect(events).toHaveLength(1);

  const nativeReply = {
    id: "native-reply-1",
    created: 2,
    type: "permission.replied" as const,
    data: { sessionID: "session", requestID: "approval", reply: "once" as const },
  };
  permissions.observe(nativeReply);
  permissions.observe({ ...nativeReply, id: "native-reply-2" });

  expect(permissions.list()).toEqual([]);
  expect(events.map(permissionEvent)).toEqual([
    expect.objectContaining({
      type: "permission_requested",
      request: expect.objectContaining({ id: "approval" }),
    }),
    {
      type: "permission_resolved",
      provider: "opencode",
      requestId: "approval",
      resolution: { behavior: "allow" },
    },
  ]);
});

test("sends an explicit denial reason and cancels a question while cleaning both pending maps", async () => {
  const { state, permissions, events } = createPermissions();
  state.permissionRequests = [
    { id: "approval", sessionID: "session", action: "shell", resources: ["rm -rf"] },
  ];
  state.forms = [
    {
      id: "question",
      sessionID: "session",
      title: "Continue?",
      fields: [{ key: "answer", type: "string" }],
    },
  ];

  await permissions.reconcile("session");
  await permissions.respondToPermission("approval", {
    behavior: "deny",
    message: "Do not remove files.",
  });
  await permissions.respondToPermission("question", { behavior: "deny" });

  expect(state.replies).toEqual([
    {
      sessionID: "session",
      requestID: "approval",
      decision: "reject",
      message: "Do not remove files.",
    },
  ]);
  expect(state.cancellations).toEqual([{ sessionID: "session", formID: "question" }]);
  expect(permissions.list()).toEqual([]);
  expect(events.map(permissionEvent)).toEqual([
    expect.objectContaining({
      type: "permission_requested",
      request: expect.objectContaining({ id: "approval" }),
    }),
    expect.objectContaining({
      type: "permission_requested",
      request: expect.objectContaining({ id: "question" }),
    }),
    {
      type: "permission_resolved",
      provider: "opencode",
      requestId: "approval",
      resolution: { behavior: "deny", message: "Do not remove files." },
    },
    {
      type: "permission_resolved",
      provider: "opencode",
      requestId: "question",
      resolution: { behavior: "deny" },
    },
  ]);
});

test("resolves a request dropped by OpenCode and allows the same request id to recover", async () => {
  const { state, permissions, events } = createPermissions();
  state.permissionRequests = [
    { id: "approval", sessionID: "session", action: "shell", resources: ["pwd"] },
  ];
  state.replyError = new ClientError("Transport", {
    cause: new OpenCodeHttpError({
      operation: "/api/session/session/permission/approval/reply",
      status: 404,
      html: false,
    }),
  });

  await permissions.reconcile("session");
  state.permissionRequests = [];
  await permissions.respondToPermission("approval", { behavior: "allow" });

  expect(permissions.list()).toEqual([]);
  expect(events.at(-1)).toEqual({
    type: "permission_resolved",
    provider: "opencode",
    requestId: "approval",
    resolution: {
      behavior: "deny",
      message: "OpenCode no longer has this request.",
    },
  });

  state.permissionRequests = [
    { id: "approval", sessionID: "session", action: "shell", resources: ["pwd"] },
  ];
  await permissions.reconcile("session");
  expect(permissions.list().map((request) => request.id)).toEqual(["approval"]);
  expect(events.filter((event) => event.type === "permission_requested")).toHaveLength(2);
});

test("auto-accepts a live request once and emits only its resolved decision", async () => {
  const { state, permissions, events } = createPermissions({
    provider: "opencode",
    cwd: "/tmp/project",
    providerOptions: { auto_accept: true },
  });
  state.permissionRequests = [
    { id: "approval", sessionID: "session", action: "shell", resources: ["pwd"] },
  ];

  await permissions.reconcile("session");

  expect(state.replies).toEqual([
    { sessionID: "session", requestID: "approval", decision: "once" },
  ]);
  expect(permissions.list()).toEqual([]);
  expect(events.map(permissionEvent)).toEqual([
    {
      type: "permission_resolved",
      provider: "opencode",
      requestId: "approval",
      resolution: { behavior: "allow" },
    },
  ]);
});
