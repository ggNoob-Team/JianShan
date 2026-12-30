import { ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";
import {
  AgentSideConnection,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type Agent,
  type AgentCapabilities,
  type InitializeRequest,
  type PermissionOption,
  type SessionUpdate,
  type RequestPermissionRequest,
} from "@agentclientprotocol/sdk";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";

import { createTestLogger } from "../../../test-utils/test-logger.js";
import { spawnProcess } from "../../../utils/spawn.js";
import type { ProcessTerminator, TerminateWithTreeKillOptions } from "../../../utils/tree-kill.js";
import type { AgentSession, AgentStreamEvent } from "../agent-sdk-types.js";
import { ACPAgentClient } from "./acp-agent.js";

vi.mock(import("../../../utils/spawn.js"), async (original) => ({
  ...(await original()),
  spawnProcess: vi.fn<typeof spawnProcess>(),
}));
vi.mock(import("../provider-launch-config.js"), async (original) => ({
  ...(await original()),
  async checkProviderLaunchAvailable() {
    return { available: true, resolvedPath: "/offline/acp" };
  },
}));

const provider = "offline-acp";
const sessionId = "native-wave192";
const cwd = "/tmp/paseo-acp-wave192";
const clientMessageId = "client-wave192";
const assistantId = "assistant-wave192";
const config = { provider, cwd };
const handle = { provider, sessionId, metadata: { cwd } };
const closable = { sessionCapabilities: { close: {} } };
const normalStop = { gracefulTimeoutMs: 2000, forceTimeoutMs: 2000 };

class MemoryChild extends ChildProcess {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly terminations: TerminateWithTreeKillOptions[] = [];
  readonly closedSessions: string[] = [];
  readonly handshakes: InitializeRequest[] = [];
  readonly peer: AgentSideConnection;

  constructor(
    capabilities: AgentCapabilities,
    handlers: (peer: AgentSideConnection) => Partial<Agent>,
  ) {
    super();
    const incoming = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.stdin.on("data", (bytes: Buffer) => controller.enqueue(bytes));
        this.stdin.once("close", () => controller.close());
      },
    });
    const outgoing = new WritableStream<Uint8Array>({
      write: (bytes) => {
        this.stdout.write(bytes);
      },
    });
    this.peer = new AgentSideConnection(
      (peer) => ({
        initialize: async (request) => {
          this.handshakes.push(request);
          return { protocolVersion: PROTOCOL_VERSION, agentCapabilities: capabilities };
        },
        async authenticate() {
          throw new Error("Authentication is not part of the offline protocol");
        },
        async newSession() {
          return { sessionId };
        },
        async prompt() {
          throw new Error("unexpected prompt");
        },
        cancel: async () => {},
        unstable_closeSession: async (request) => {
          this.closedSessions.push(request.sessionId);
          return {};
        },
        ...handlers(peer),
      }),
      ndJsonStream(outgoing, incoming),
    );
    vi.mocked(spawnProcess).mockImplementationOnce(() => {
      queueMicrotask(() => this.emit("spawn"));
      return this;
    });
    onTestFinished(() => this.disposePipes());
  }

  disposePipes(): void {
    this.stdin.destroy();
    this.stdout.end();
    this.stderr.end();
  }
}

const terminate: ProcessTerminator = async (child, options) => {
  if (!(child instanceof MemoryChild)) throw new Error("unexpected child");
  child.terminations.push(options);
  child.disposePipes();
  await child.peer.closed;
  return "terminated";
};

function client(): ACPAgentClient {
  return new ACPAgentClient({
    provider,
    logger: createTestLogger(),
    defaultCommand: ["offline-acp", "--stdio"],
    terminateProcess: terminate,
    now: () => 1000,
  });
}

function record(session: AgentSession): AgentStreamEvent[] {
  const events: AgentStreamEvent[] = [];
  const stop = session.subscribe((event) => events.push(event));
  onTestFinished(stop);
  return events;
}

function notify(peer: AgentSideConnection, update: SessionUpdate, id = sessionId) {
  return peer.sessionUpdate({ sessionId: id, update });
}

function user(text: string): SessionUpdate {
  return {
    sessionUpdate: "user_message_chunk",
    messageId: clientMessageId,
    content: { type: "text", text },
  };
}

function answer(text: string): SessionUpdate {
  return {
    sessionUpdate: "agent_message_chunk",
    messageId: assistantId,
    content: { type: "text", text },
  };
}

async function history(session: AgentSession): Promise<AgentStreamEvent[]> {
  const events: AgentStreamEvent[] = [];
  for await (const event of session.streamHistory()) events.push(event);
  return events;
}

async function waitForPermissionRequest(
  events: AgentStreamEvent[],
): Promise<Extract<AgentStreamEvent, { type: "permission_requested" }>> {
  return vi.waitFor(() => {
    const requested = events.find((event) => event.type === "permission_requested");
    if (requested?.type !== "permission_requested") throw new Error("Expected permission request");
    return requested;
  });
}

afterEach(() => {
  vi.mocked(spawnProcess).mockReset();
});

test("runs a tool lifecycle, forwards usage, and ignores late traffic from another session", async () => {
  const child = new MemoryChild(closable, (peer) => ({
    async prompt(request) {
      expect(request.sessionId).toBe(sessionId);
      await notify(peer, user("provider echo"));
      await notify(peer, {
        sessionUpdate: "tool_call",
        toolCallId: "lookup",
        kind: "search",
        title: "Docs",
        status: "in_progress",
        rawInput: { query: "reference" },
      });
      await notify(peer, { sessionUpdate: "usage_update", used: 42, size: 1000 });
      await notify(
        peer,
        {
          sessionUpdate: "tool_call_update",
          toolCallId: "lookup",
          status: "completed",
          rawOutput: { text: "found" },
        },
        "late-session",
      );
      await notify(peer, {
        sessionUpdate: "tool_call_update",
        toolCallId: "lookup",
        status: "completed",
        rawOutput: { text: "found" },
      });
      await notify(peer, answer("done"));
      return { stopReason: "end_turn", usage: { inputTokens: 4, outputTokens: 2 } };
    },
  }));

  const session = await client().createSession(config);
  onTestFinished(() => session.close());
  const events = record(session);
  const result = await session.run("inspect", { clientMessageId });

  expect(child.handshakes).toHaveLength(1);
  expect(result.timeline).toEqual([
    { type: "user_message", text: "inspect", messageId: clientMessageId, clientMessageId },
    {
      type: "tool_call",
      callId: "lookup",
      name: "search",
      status: "running",
      error: null,
      detail: {
        type: "search",
        query: "reference",
        toolName: "search",
        content: undefined,
        filePaths: undefined,
      },
      metadata: { kind: "search", title: "Docs" },
    },
    {
      type: "tool_call",
      callId: "lookup",
      name: "search",
      status: "completed",
      error: null,
      detail: {
        type: "search",
        query: "reference",
        toolName: "search",
        content: "found",
        filePaths: undefined,
      },
      metadata: { kind: "search", title: "Docs" },
    },
    { type: "assistant_message", text: "done", messageId: assistantId },
  ]);
  expect(result.usage).toEqual({ inputTokens: 4, outputTokens: 2 });
  const started = events.find((event) => event.type === "turn_started");
  if (started?.type !== "turn_started" || !started.turnId)
    throw new Error("Expected a started turn for usage correlation");
  expect(events).toContainEqual({
    type: "usage_updated",
    provider,
    turnId: started.turnId,
    usage: { contextWindowMaxTokens: 1000, contextWindowUsedTokens: 42 },
  });
  expect(events.filter((event) => event.type === "timeline")).toHaveLength(4);
});

test("maps a local ACP permission decision to the selected native option", async () => {
  const child = new MemoryChild(closable, () => ({}));
  const session = await client().createSession(config);
  onTestFinished(() => session.close());
  const events = record(session);
  const options: PermissionOption[] = [
    { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
    { optionId: "reject", name: "Reject", kind: "reject_once" },
  ];
  const permission = child.peer.requestPermission({
    sessionId,
    toolCall: { toolCallId: "edit-1", title: "Edit file", kind: "edit", status: "pending" },
    options,
  } satisfies RequestPermissionRequest);

  const requested = await waitForPermissionRequest(events);
  await session.respondToPermission(requested.request.id, {
    behavior: "allow",
    selectedActionId: "allow-once",
  });

  await expect(permission).resolves.toEqual({
    outcome: { outcome: "selected", optionId: "allow-once" },
  });
  expect(session.getPendingPermissions()).toEqual([]);
  expect(events).toContainEqual({
    type: "permission_resolved",
    provider,
    requestId: requested.request.id,
    resolution: { behavior: "allow", selectedActionId: "allow-once" },
  });
  expect(child.terminations).toEqual([]);
});

test("closing a session cancels an unresolved permission and is idempotent", async () => {
  const child = new MemoryChild(closable, () => ({}));
  const session = await client().createSession(config);
  const events = record(session);
  const permission = child.peer.requestPermission({
    sessionId,
    toolCall: { toolCallId: "write-1", title: "Write file", kind: "edit", status: "pending" },
    options: [{ optionId: "reject", name: "Reject", kind: "reject_once" }],
  } satisfies RequestPermissionRequest);

  await waitForPermissionRequest(events);
  await session.close();
  await session.close();

  await expect(permission).resolves.toEqual({ outcome: { outcome: "cancelled" } });
  expect(session.getPendingPermissions()).toEqual([]);
  expect(child.closedSessions).toEqual([sessionId]);
  expect(child.terminations).toEqual([normalStop]);
  expect(events.filter((event) => event.type === "permission_resolved")).toEqual([
    expect.objectContaining({
      provider,
      resolution: { behavior: "deny", message: "Permission request canceled" },
    }),
  ]);
});

test("replays a resumed session once, then accepts a new prompt on the recovered transport", async () => {
  const child = new MemoryChild({ ...closable, loadSession: true }, (peer) => ({
    async loadSession(request) {
      expect(request).toEqual({ sessionId, cwd, mcpServers: [] });
      await notify(peer, user("replayed prompt"));
      await notify(peer, answer("replayed answer"));
      return {};
    },
    async unstable_resumeSession(request) {
      expect(request).toEqual({ sessionId, cwd, mcpServers: [] });
      await notify(peer, user("replayed prompt"));
      await notify(peer, answer("replayed answer"));
      return {};
    },
    async prompt(request) {
      expect(request.sessionId).toBe(sessionId);
      await notify(peer, answer("live answer"));
      return { stopReason: "end_turn" };
    },
  }));
  const session = await client().resumeSession(handle);
  onTestFinished(() => session.close());

  await expect(history(session)).resolves.toEqual([
    {
      type: "timeline",
      provider,
      item: { type: "user_message", text: "replayed prompt", messageId: clientMessageId },
    },
    {
      type: "timeline",
      provider,
      item: { type: "assistant_message", text: "replayed answer", messageId: assistantId },
    },
  ]);
  await expect(history(session)).resolves.toEqual([]);
  await expect(session.run("continue", { clientMessageId })).resolves.toMatchObject({
    sessionId,
    finalText: "live answer",
  });
  expect(child.terminations).toEqual([]);
  await session.close();
  expect(child.closedSessions).toEqual([sessionId]);
});

test("preserves a resume protocol error while terminating the failed ACP child", async () => {
  const child = new MemoryChild({ ...closable, loadSession: true }, () => ({
    async loadSession() {
      throw new RequestError(-32602, "Load rejected", { message: "revision not found" });
    },
    async unstable_resumeSession() {
      throw new RequestError(-32602, "Load rejected", { message: "revision not found" });
    },
  }));

  await expect(client().resumeSession(handle)).rejects.toMatchObject({
    name: "ACPRequestError",
    code: -32602,
    message: "Load rejected: revision not found",
  });
  expect(child.terminations).toEqual([normalStop]);
  expect(child.peer.signal.aborted).toBe(true);
});

test("drops invalid context usage and forwards a valid usage snapshot from the live session", async () => {
  const child = new MemoryChild(closable, () => ({}));
  const session = await client().createSession(config);
  const events = record(session);

  await notify(child.peer, { sessionUpdate: "usage_update", used: -1, size: 1000 });
  await notify(child.peer, { sessionUpdate: "usage_update", used: 5, size: 0 });
  await notify(child.peer, { sessionUpdate: "usage_update", used: 5, size: 1000 });

  expect(events.filter((event) => event.type === "usage_updated")).toEqual([
    {
      type: "usage_updated",
      provider,
      turnId: undefined,
      usage: { contextWindowMaxTokens: 1000, contextWindowUsedTokens: 5 },
    },
  ]);
  await session.close();
  expect(child.terminations).toEqual([normalStop]);
});

test("cleans up a child when creating a native session fails during initialization", async () => {
  const child = new MemoryChild(closable, () => ({
    async newSession() {
      throw new Error("session/new failed");
    },
  }));

  await expect(client().createSession(config)).rejects.toThrow("session/new failed");
  expect(child.terminations).toEqual([normalStop]);
  expect(child.peer.signal.aborted).toBe(true);
});
