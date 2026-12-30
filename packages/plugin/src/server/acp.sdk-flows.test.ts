import {
  AgentSideConnection,
  RequestError,
  type Agent,
  type AgentCapabilities,
  type SessionInfo,
  type SessionUpdate,
} from "@agentclientprotocol/sdk";
import { afterEach, describe, expect, it } from "vitest";
import type { AcpStreamMessage } from "./acp.js";
import { runAcpProvider } from "./acp.js";
import type {
  ProviderConnection,
  ProviderEvent,
  ProviderInput,
  ProviderSessionConfig,
} from "./provider.js";

type PromptRequest = Parameters<Agent["prompt"]>[0];
type PromptResponse = Awaited<ReturnType<Agent["prompt"]>>;
type NewSessionRequest = Parameters<Agent["newSession"]>[0];
type LoadSessionRequest = Parameters<NonNullable<Agent["loadSession"]>>[0];
type ListSessionsRequest = Parameters<NonNullable<Agent["listSessions"]>>[0];

interface FakeAcpInstance {
  connection: AgentSideConnection | null;
  newSessionRequests: NewSessionRequest[];
  loadSessionRequests: LoadSessionRequest[];
  listSessionsRequests: ListSessionsRequest[];
  promptRequests: PromptRequest[];
  cancelCount: number;
  closeSessionIds: string[];
}

interface FakeAcpOptions {
  agentCapabilities?: AgentCapabilities;
  sessionInfos?: SessionInfo[];
  onPrompt?: (
    instance: FakeAcpInstance,
    request: PromptRequest,
    connection: AgentSideConnection,
  ) => Promise<PromptResponse>;
}

interface FakeAcpHarness {
  connector: () => {
    writable: WritableStream<AcpStreamMessage>;
    readable: ReadableStream<AcpStreamMessage>;
  };
  instances: FakeAcpInstance[];
}

function createFakeAcp(options: FakeAcpOptions = {}): FakeAcpHarness {
  const instances: FakeAcpInstance[] = [];

  const connector = () => {
    const clientToAgent = new TransformStream<AcpStreamMessage>();
    const agentToClient = new TransformStream<AcpStreamMessage>();
    const instance: FakeAcpInstance = {
      connection: null,
      newSessionRequests: [],
      loadSessionRequests: [],
      listSessionsRequests: [],
      promptRequests: [],
      cancelCount: 0,
      closeSessionIds: [],
    };

    const agent: Agent = {
      initialize: async (request) => ({
        protocolVersion: request.protocolVersion,
        agentCapabilities: options.agentCapabilities ?? {},
      }),
      authenticate: async () => ({}),
      newSession: async (request) => {
        instance.newSessionRequests.push(request);
        return { sessionId: "native-new", modes: null, configOptions: [] };
      },
      loadSession: async (request) => {
        instance.loadSessionRequests.push(request);
        return { sessionId: request.sessionId, modes: null, configOptions: [] };
      },
      listSessions: async (request) => {
        instance.listSessionsRequests.push(request);
        return { sessions: options.sessionInfos ?? [] };
      },
      prompt: async (request) => {
        instance.promptRequests.push(request);
        if (options.onPrompt && instance.connection) {
          return options.onPrompt(instance, request, instance.connection);
        }
        return { stopReason: "end_turn" };
      },
      cancel: async () => {
        instance.cancelCount += 1;
      },
      closeSession: async (request) => {
        instance.closeSessionIds.push(request.sessionId);
        return {};
      },
    };

    const connection = new AgentSideConnection(() => agent, {
      writable: agentToClient.writable,
      readable: clientToAgent.readable,
    });
    instance.connection = connection;
    instances.push(instance);

    return {
      writable: clientToAgent.writable,
      readable: agentToClient.readable,
    };
  };

  return { connector, instances };
}

function openInput(
  overrides: Partial<ProviderSessionConfig> = {},
): Extract<ProviderInput, { type: "session.open" }> {
  return {
    type: "session.open",
    requestId: "open-1",
    sessionId: "session-1",
    config: {
      cwd: "/repo",
      env: {},
      mcpServers: {},
      settings: {},
      persist: true,
      ...overrides,
    },
    history: "skip",
  };
}

function textChunk(text: string): SessionUpdate {
  return {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text },
  };
}

async function waitForEvent(
  events: ProviderEvent[],
  predicate: (event: ProviderEvent) => boolean,
): Promise<ProviderEvent> {
  await expect.poll(() => events.some(predicate), { timeout: 3_000 }).toBe(true);
  const event = events.find(predicate);
  if (!event) throw new Error("Expected event was not emitted");
  return event;
}

const activeConnections: ProviderConnection[] = [];

afterEach(async () => {
  await Promise.all(activeConnections.splice(0).map((connection) => connection.close()));
});

describe("ACP provider SDK lifecycle flows", () => {
  it("forwards session metadata, translates command prompts, and orders turn events", async () => {
    const harness = createFakeAcp({
      onPrompt: async (_instance, request, connection) => {
        await connection.sessionUpdate({
          sessionId: request.sessionId,
          update: textChunk("reply"),
        });
        return { stopReason: "end_turn" };
      },
    });
    const registration = runAcpProvider({
      id: "sdk-lifecycle",
      label: "SDK lifecycle",
      connector: harness.connector,
    });
    const connection = await registration.connect({
      versions: [1],
      capabilities: ["prompt.message", "prompt.command"],
    });
    activeConnections.push(connection);
    const events: ProviderEvent[] = [];
    connection.onEvent((event) => events.push(event));

    await connection.send(
      openInput({
        systemPrompt: "Be concise",
        providerOptions: { temperature: 0.2 },
        title: "Lifecycle test",
      }),
    );
    await waitForEvent(events, (event) => event.type === "session.ready");

    const live = harness.instances[1];
    if (!live) throw new Error("Expected probe and live ACP instances");
    expect(live.newSessionRequests[0]).toMatchObject({
      cwd: "/repo",
      mcpServers: [],
    });

    await connection.send({
      type: "session.prompt",
      sessionId: "session-1",
      prompt: {
        clientMessageId: "command-1",
        delivery: "auto",
        input: { type: "command", name: "review", arguments: "files" },
      },
    });
    await waitForEvent(
      events,
      (event) =>
        event.type === "session.turn" &&
        event.turnId === "acp:command-1" &&
        event.state === "completed",
    );

    expect(live.promptRequests[0]?.prompt).toEqual([{ type: "text", text: "/review files" }]);
    const turnEvents = events
      .filter(
        (event) =>
          event.type === "timeline.item" ||
          event.type === "session.prompt_result" ||
          event.type === "session.turn",
      )
      .map((event) => event.type);
    expect(turnEvents).toEqual([
      "timeline.item",
      "session.prompt_result",
      "session.turn",
      "timeline.item",
      "session.turn",
    ]);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "timeline.item",
        item: expect.objectContaining({ type: "assistant_message", text: "reply" }),
      }),
    );
  });

  it("loads persisted ACP sessions and closes them before removing the boundary session", async () => {
    const harness = createFakeAcp({ agentCapabilities: { loadSession: true } });
    const registration = runAcpProvider({
      id: "sdk-persistence",
      label: "SDK persistence",
      connector: harness.connector,
    });
    const connection = await registration.connect({
      versions: [1],
      capabilities: ["prompt.message", "session.persistence"],
    });
    activeConnections.push(connection);
    const events: ProviderEvent[] = [];
    connection.onEvent((event) => events.push(event));

    await connection.send({
      ...openInput({ title: "Restored" }),
      persistence: { version: 1, data: { sessionId: "native-restored" } },
    });
    await waitForEvent(events, (event) => event.type === "session.ready");

    const live = harness.instances[1];
    if (!live) throw new Error("Expected the live ACP instance");
    expect(live.newSessionRequests).toEqual([]);
    expect(live.loadSessionRequests[0]).toMatchObject({
      sessionId: "native-restored",
      cwd: "/repo",
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "session.opened",
        persistence: { version: 1, data: { sessionId: "native-restored" } },
      }),
    );

    await connection.send({
      type: "session.close",
      requestId: "close-1",
      sessionId: "session-1",
    });
    await waitForEvent(
      events,
      (event) => event.type === "request.completed" && event.requestId === "close-1",
    );
    expect(live.closeSessionIds).toEqual(["native-restored"]);
    expect(events).toContainEqual({ type: "session.closed", sessionId: "session-1" });
    await expect(
      connection.send({
        type: "session.prompt",
        sessionId: "session-1",
        prompt: {
          clientMessageId: "after-close",
          delivery: "auto",
          input: { type: "message", content: [{ type: "text", text: "too late" }] },
        },
      }),
    ).rejects.toThrow("Unknown session: session-1");
  });

  it("maps ACP session listings through the provider persistence envelope and applies the limit", async () => {
    const harness = createFakeAcp({
      agentCapabilities: { sessionCapabilities: { list: {} } },
      sessionInfos: [
        { sessionId: "native-1", cwd: "/repo", title: "First", updatedAt: "2026-12-01T00:00:00Z" },
        { sessionId: "native-2", cwd: "/repo", title: "Second", updatedAt: "2026-12-02T00:00:00Z" },
      ],
    });
    const registration = runAcpProvider({
      id: "sdk-list",
      label: "SDK list",
      connector: harness.connector,
    });
    const connection = await registration.connect({
      versions: [1],
      capabilities: ["session.list"],
    });
    activeConnections.push(connection);
    const events: ProviderEvent[] = [];
    connection.onEvent((event) => events.push(event));

    await connection.send({ type: "sessions", requestId: "list-1", cwd: "/repo", limit: 1 });
    const listed = await waitForEvent(events, (event) => event.type === "sessions");
    expect(listed).toMatchObject({
      type: "sessions",
      requestId: "list-1",
      sessions: expect.arrayContaining([
        expect.objectContaining({
          persistence: { version: 1, data: { sessionId: "native-2" } },
          cwd: "/repo",
          title: "Second",
          updatedAt: "2026-12-02T00:00:00Z",
        }),
      ]),
    });
  });

  it("reports an ACP prompt rejection as a failed turn without losing the prompt identity", async () => {
    const harness = createFakeAcp({
      onPrompt: async () => {
        throw RequestError.internalError(undefined, "model unavailable");
      },
    });
    const registration = runAcpProvider({
      id: "sdk-failure",
      label: "SDK failure",
      connector: harness.connector,
    });
    const connection = await registration.connect({
      versions: [1],
      capabilities: ["prompt.message"],
    });
    activeConnections.push(connection);
    const events: ProviderEvent[] = [];
    connection.onEvent((event) => events.push(event));
    await connection.send(openInput());
    await waitForEvent(events, (event) => event.type === "session.ready");

    await connection.send({
      type: "session.prompt",
      sessionId: "session-1",
      prompt: {
        clientMessageId: "failed-1",
        delivery: "auto",
        input: { type: "message", content: [{ type: "text", text: "fail" }] },
      },
    });
    const failed = await waitForEvent(
      events,
      (event) =>
        event.type === "session.turn" &&
        event.turnId === "acp:failed-1" &&
        event.state === "failed",
    );
    expect(failed).toEqual({
      type: "session.turn",
      sessionId: "session-1",
      turnId: "acp:failed-1",
      state: "failed",
      error: {
        message: "Internal error: model unavailable",
        code: "-32603",
        diagnostic: "Internal error: model unavailable | code=-32603",
      },
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "session.prompt_result",
        clientMessageId: "failed-1",
        result: { type: "turn", turnId: "acp:failed-1" },
      }),
    );
  });

  it("rejects unknown sessions before touching the ACP adapter", async () => {
    const harness = createFakeAcp();
    const registration = runAcpProvider({
      id: "sdk-admission",
      label: "SDK admission",
      connector: harness.connector,
    });
    const connection = await registration.connect({
      versions: [1],
      capabilities: ["prompt.message"],
    });
    activeConnections.push(connection);

    const rejectedPrompt = connection.send({
      type: "session.prompt",
      sessionId: "missing",
      prompt: {
        clientMessageId: "missing-1",
        delivery: "auto",
        input: { type: "message", content: [{ type: "text", text: "missing" }] },
      },
    });
    await expect(rejectedPrompt).rejects.toBeInstanceOf(Error);
    await expect(rejectedPrompt).rejects.toThrow("Unknown session: missing");
    expect(harness.instances).toHaveLength(1);
    expect(harness.instances[0]?.promptRequests).toEqual([]);
  });
});
