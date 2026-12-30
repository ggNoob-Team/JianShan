import {
  AgentSideConnection,
  type Agent,
  type AgentCapabilities,
  type PromptResponse,
} from "@agentclientprotocol/sdk";
import { setImmediate as nextTurn } from "node:timers/promises";
import { describe, expect, test } from "vitest";

import { runAcpProvider } from "../acp.js";
import type { AcpStreamMessage } from "../acp.js";
import type { ProviderEvent, ProviderInput } from "../provider.js";

interface Harness {
  connector: () => {
    writable: WritableStream<AcpStreamMessage>;
    readable: ReadableStream<AcpStreamMessage>;
  };
  prompts: string[];
  closeSessions: string[];
}

function createHarness(mode: "success" | "fail"): Harness {
  const prompts: string[] = [];
  const closeSessions: string[] = [];
  return {
    prompts,
    closeSessions,
    connector() {
      const clientToAgent = new TransformStream<AcpStreamMessage>();
      const agentToClient = new TransformStream<AcpStreamMessage>();
      const agent: Agent = {
        initialize: async (request) => ({
          protocolVersion: request.protocolVersion,
          agentCapabilities: { sessionCapabilities: { close: {} } } satisfies AgentCapabilities,
        }),
        authenticate: async () => ({}),
        newSession: async () => ({ sessionId: "native-session", modes: null, configOptions: [] }),
        prompt: async (request): Promise<PromptResponse> => {
          const first = request.prompt[0];
          prompts.push(first?.type === "text" ? first.text : "non-text");
          if (mode === "fail" && first?.type === "text" && first.text === "first") {
            throw new Error("offline ACP prompt failure");
          }
          return {
            stopReason: "end_turn",
            usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 },
          };
        },
        cancel: async () => {},
        closeSession: async (request) => {
          closeSessions.push(request.sessionId);
          return {};
        },
      };
      const agentConnection = new AgentSideConnection(() => agent, {
        writable: agentToClient.writable,
        readable: clientToAgent.readable,
      });
      if (agentConnection.signal.aborted) throw new Error("ACP in-memory agent aborted");
      return { writable: clientToAgent.writable, readable: agentToClient.readable };
    },
  };
}

async function drain(): Promise<void> {
  await nextTurn();
  await nextTurn();
}
async function waitForEvent(
  events: ProviderEvent[],
  predicate: (event: ProviderEvent) => boolean,
): Promise<ProviderEvent> {
  while (true) {
    const event = events.find(predicate);
    if (event) return event;
    await nextTurn();
  }
}

function openInput(): Extract<ProviderInput, { type: "session.open" }> {
  return {
    type: "session.open",
    requestId: "open-1",
    sessionId: "boundary-1",
    config: { cwd: "/offline", env: {}, mcpServers: {}, settings: {}, persist: true },
    history: "skip",
  };
}

describe("ACP in-memory connection boundary", () => {
  test("opens, streams a successful prompt, and closes the native session", async () => {
    const harness = createHarness("success");
    const registration = runAcpProvider({
      id: "offline-acp",
      label: "Offline ACP",
      connector: harness.connector,
    });
    const connection = await registration.connect({
      versions: [1],
      capabilities: ["prompt.message"],
    });
    const events: ProviderEvent[] = [];
    connection.onEvent((event) => events.push(event));

    await connection.send(openInput());
    await drain();
    await connection.send({
      type: "session.prompt",
      sessionId: "boundary-1",
      prompt: {
        clientMessageId: "prompt-1",
        delivery: "auto",
        input: { type: "message", content: [{ type: "text", text: "hello" }] },
      },
    });
    await waitForEvent(
      events,
      (event) =>
        event.type === "session.turn" &&
        event.turnId === "acp:prompt-1" &&
        event.state === "completed",
    );

    expect(harness.prompts).toEqual(["hello"]);
    expect(events).toContainEqual({
      type: "session.prompt_result",
      sessionId: "boundary-1",
      clientMessageId: "prompt-1",
      result: { type: "turn", turnId: "acp:prompt-1" },
    });
    expect(events).toContainEqual({
      type: "session.turn",
      sessionId: "boundary-1",
      turnId: "acp:prompt-1",
      state: "completed",
    });

    await connection.send({ type: "session.close", requestId: "close-1", sessionId: "boundary-1" });
    await drain();
    expect(harness.closeSessions).toEqual(["native-session"]);
    expect(events).toContainEqual({ type: "session.closed", sessionId: "boundary-1" });
    await connection.close();
    await expect(connection.send({ type: "catalog", requestId: "after-close" })).rejects.toThrow(
      "ACP provider connection is closed",
    );
  });

  test("rejects an unknown session and recovers on the next valid prompt", async () => {
    const harness = createHarness("success");
    const registration = runAcpProvider({
      id: "offline-acp-failure",
      label: "Offline ACP",
      connector: harness.connector,
    });
    const connection = await registration.connect({
      versions: [1],
      capabilities: ["prompt.message"],
    });
    const events: ProviderEvent[] = [];
    connection.onEvent((event) => events.push(event));

    await connection.send(openInput());
    await drain();
    await expect(
      connection.send({
        type: "session.prompt",
        sessionId: "missing-session",
        prompt: {
          clientMessageId: "failed-1",
          delivery: "auto",
          input: { type: "message", content: [{ type: "text", text: "first" }] },
        },
      }),
    ).rejects.toThrow("Unknown session: missing-session");

    await connection.send({
      type: "session.prompt",
      sessionId: "boundary-1",
      prompt: {
        clientMessageId: "recovered-1",
        delivery: "auto",
        input: { type: "message", content: [{ type: "text", text: "second" }] },
      },
    });
    await waitForEvent(
      events,
      (event) =>
        event.type === "session.turn" &&
        event.turnId === "acp:recovered-1" &&
        event.state === "completed",
    );
    expect(harness.prompts).toEqual(["second"]);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "session.prompt_result", clientMessageId: "recovered-1" }),
    );
    await connection.close();
  });
});
