import { AgentSideConnection, type Agent, type PromptResponse } from "@agentclientprotocol/sdk";
import { setImmediate as nextTurn } from "node:timers/promises";
import { expect, test } from "vitest";
import { runAcpProvider } from "../acp.js";
import type { AcpStreamMessage } from "../acp.js";
import type { ProviderEvent, ProviderInput } from "../provider.js";

interface HarnessOptions {
  loadSession?: boolean;
  prompt?: (
    connection: AgentSideConnection,
    request: Parameters<NonNullable<Agent["prompt"]>>[0],
  ) => Promise<PromptResponse>;
}

interface Harness {
  connector(): {
    writable: WritableStream<AcpStreamMessage>;
    readable: ReadableStream<AcpStreamMessage>;
  };
  promptCount: number;
  cancelCount: number;
  closeCount: number;
  agentConnections: AgentSideConnection[];
  loadSessionRequests: string[];
  permissionResponses: unknown[];
}

function createHarness(options: HarnessOptions = {}): Harness {
  const state: Harness = {
    connector: () => {
      throw new Error("not initialized");
    },
    promptCount: 0,
    cancelCount: 0,
    closeCount: 0,
    agentConnections: [],
    loadSessionRequests: [],
    permissionResponses: [],
  };
  state.connector = () => {
    const clientToAgent = new TransformStream<AcpStreamMessage>();
    const agentToClient = new TransformStream<AcpStreamMessage>();
    let agentConnection: AgentSideConnection | null = null;
    const agent: Agent = {
      initialize: async (request) => ({
        protocolVersion: request.protocolVersion,
        agentCapabilities: {
          sessionCapabilities: { close: {} },
          ...(options.loadSession ? { loadSession: true } : {}),
        },
      }),
      authenticate: async () => ({}),
      newSession: async () => ({ sessionId: "native", modes: null, configOptions: [] }),
      loadSession: options.loadSession
        ? async (request) => {
            state.loadSessionRequests.push(request.sessionId);
            return { sessionId: request.sessionId, modes: null, configOptions: [] };
          }
        : undefined,
      prompt: async (request) => {
        state.promptCount += 1;
        if (options.prompt && agentConnection) return options.prompt(agentConnection, request);
        return { stopReason: "end_turn" };
      },
      cancel: async () => {
        state.cancelCount += 1;
      },
      closeSession: async () => {
        state.closeCount += 1;
        return {};
      },
    };
    agentConnection = new AgentSideConnection(() => agent, {
      writable: agentToClient.writable,
      readable: clientToAgent.readable,
    });
    state.agentConnections.push(agentConnection);
    return { writable: clientToAgent.writable, readable: agentToClient.readable };
  };
  return state;
}

function open(): Extract<ProviderInput, { type: "session.open" }> {
  return {
    type: "session.open",
    requestId: "open",
    sessionId: "boundary",
    config: { cwd: "/offline", env: {}, mcpServers: {}, settings: {}, persist: true },
    history: "skip",
  };
}

async function settle(): Promise<void> {
  await nextTurn();
  await nextTurn();
}

test("correlates session requests, rejects duplicate opens, cancels unknown work, and releases native close", async () => {
  const harness = createHarness();
  const registration = runAcpProvider({
    id: "offline",
    label: "Offline",
    connector: harness.connector,
  });
  const connection = await registration.connect({
    versions: [1],
    capabilities: ["prompt.message"],
  });
  const events: ProviderEvent[] = [];
  connection.onEvent((event) => events.push(event));
  await connection.send(open());
  await settle();
  await settle();
  await expect(connection.send(open())).rejects.toThrow("Session already exists: boundary");
  await expect(
    connection.send({ type: "request.cancel", requestId: "missing-request" }),
  ).rejects.toThrow("Provider does not support request.cancel");
  await connection.send({
    type: "session.interrupt",
    requestId: "interrupt",
    sessionId: "boundary",
  });
  await settle();
  expect(harness.cancelCount).toBe(1);
  expect(events).toContainEqual({ type: "request.completed", requestId: "interrupt" });
  await connection.send({ type: "session.close", requestId: "close", sessionId: "boundary" });
  await settle();
  expect(harness.closeCount).toBe(1);
  await connection.close();
  expect(harness.agentConnections[0]?.signal.aborted).toBe(true);
  await expect(connection.send({ type: "catalog", requestId: "late" })).rejects.toThrow(
    "ACP provider connection is closed",
  );
});

test("recovers after a failed admission and keeps a later valid prompt correlated", async () => {
  const harness = createHarness();
  const connection = await runAcpProvider({
    id: "offline-retry",
    label: "Offline",
    connector: harness.connector,
  }).connect({ versions: [1], capabilities: ["prompt.message"] });
  const events: ProviderEvent[] = [];
  connection.onEvent((event) => events.push(event));
  await connection.send(open());
  await settle();
  await settle();
  await expect(
    connection.send({
      type: "session.prompt",
      sessionId: "missing",
      prompt: {
        clientMessageId: "bad",
        delivery: "auto",
        input: { type: "message", content: [{ type: "text", text: "bad" }] },
      },
    }),
  ).rejects.toThrow("Unknown session: missing");
  await connection.send({
    type: "session.prompt",
    sessionId: "boundary",
    prompt: {
      clientMessageId: "good",
      delivery: "auto",
      input: { type: "message", content: [{ type: "text", text: "good" }] },
    },
  });
  await settle();
  expect(harness.promptCount).toBe(1);
  expect(events).toContainEqual(
    expect.objectContaining({ type: "session.prompt_result", clientMessageId: "good" }),
  );
  await connection.close();
});

test("forwards bidirectional assistant updates and correlates tool callbacks", async () => {
  const harness = createHarness({
    prompt: async (agentConnection) => {
      await agentConnection.sessionUpdate({
        sessionId: "native",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "reply" } },
      });
      return { stopReason: "end_turn" };
    },
  });
  const connection = await runAcpProvider({
    id: "offline-stream",
    label: "Offline",
    connector: harness.connector,
  }).connect({ versions: [1], capabilities: ["prompt.message"] });
  const events: ProviderEvent[] = [];
  connection.onEvent((event) => events.push(event));
  await connection.send(open());
  await settle();
  await connection.send({
    type: "session.prompt",
    sessionId: "boundary",
    prompt: {
      clientMessageId: "stream-1",
      delivery: "auto",
      input: { type: "message", content: [{ type: "text", text: "hello" }] },
    },
  });
  await settle();
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "timeline.item",
      item: expect.objectContaining({ type: "assistant_message", text: "reply" }),
    }),
  );
  expect(events).toContainEqual(
    expect.objectContaining({ type: "session.prompt_result", clientMessageId: "stream-1" }),
  );
  await connection.close();
});

test("loads persistence through the ACP load-session request and closes the restored native session", async () => {
  const harness = createHarness({ loadSession: true });
  const connection = await runAcpProvider({
    id: "offline-load",
    label: "Offline",
    connector: harness.connector,
  }).connect({ versions: [1], capabilities: ["prompt.message", "session.persistence"] });
  const events: ProviderEvent[] = [];
  let resolveOpen!: (event: ProviderEvent) => void;
  const openComplete = new Promise<ProviderEvent>((resolve) => {
    resolveOpen = resolve;
  });
  connection.onEvent((event) => {
    events.push(event);
    if (event.type === "session.ready" || event.type === "session.runtime_failed")
      resolveOpen(event);
  });
  await connection.send({
    ...open(),
    persistence: { version: 1, data: { sessionId: "native" } },
    history: "replay",
  });
  const openEvent = await openComplete;
  expect(openEvent).toEqual({ requestId: "open", sessionId: "boundary", type: "session.ready" });
  expect(harness.loadSessionRequests).toEqual(["native"]);
  await connection.send({ type: "session.close", requestId: "close-load", sessionId: "boundary" });
  await settle();
  expect(harness.closeCount).toBe(1);
  await connection.close();
});

test("routes an ACP permission callback and returns the selected action", async () => {
  const harness = createHarness({
    prompt: async (agentConnection, request) => {
      const response = await agentConnection.requestPermission({
        sessionId: request.sessionId,
        toolCall: { toolCallId: "tool-1", title: "Edit", kind: "edit", status: "pending" },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      });
      harness.permissionResponses.push(response);
      return { stopReason: "end_turn" };
    },
  });
  const connection = await runAcpProvider({
    id: "offline-permission",
    label: "Offline",
    connector: harness.connector,
  }).connect({ versions: [1], capabilities: ["prompt.message", "permission"] });
  const events: ProviderEvent[] = [];
  connection.onEvent((event) => events.push(event));
  await connection.send(open());
  await settle();
  const pending = connection.send({
    type: "session.prompt",
    sessionId: "boundary",
    prompt: {
      clientMessageId: "permission-1",
      delivery: "auto",
      input: { type: "message", content: [{ type: "text", text: "edit" }] },
    },
  });
  await settle();
  const permission = events.find(
    (event): event is Extract<ProviderEvent, { type: "session.permission" }> =>
      event.type === "session.permission",
  );
  if (!permission) throw new Error("Expected permission request");
  await connection.send({
    type: "session.permission",
    sessionId: "boundary",
    permissionId: permission.request.id,
    response: { behavior: "allow", selectedActionId: "allow" },
  });
  await pending;
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "session.permission_resolved",
      permissionId: permission.request.id,
    }),
  );
  await connection.close();
});

test("cancels an in-flight prompt and ignores its late completion after cancellation", async () => {
  let resolvePrompt!: (response: PromptResponse) => void;
  const harness = createHarness({
    prompt: async () =>
      new Promise<PromptResponse>((resolve) => {
        resolvePrompt = resolve;
      }),
  });
  const connection = await runAcpProvider({
    id: "offline-cancel",
    label: "Offline",
    connector: harness.connector,
  }).connect({ versions: [1], capabilities: ["prompt.message"] });
  const events: ProviderEvent[] = [];
  connection.onEvent((event) => events.push(event));
  await connection.send(open());
  await settle();
  const prompt = connection.send({
    type: "session.prompt",
    sessionId: "boundary",
    prompt: {
      clientMessageId: "cancel-1",
      delivery: "auto",
      input: { type: "message", content: [{ type: "text", text: "wait" }] },
    },
  });
  await settle();
  await connection.send({
    type: "session.interrupt",
    requestId: "interrupt-1",
    sessionId: "boundary",
  });
  await settle();
  expect(harness.cancelCount).toBe(1);
  resolvePrompt({ stopReason: "end_turn" });
  await prompt;
  expect(
    events.filter(
      (event) => event.type === "session.prompt_result" && event.clientMessageId === "cancel-1",
    ),
  ).toHaveLength(1);
  await connection.close();
});
