import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  PROVIDER_CAPABILITIES,
  ProviderEventSchema,
  type ProviderConnection,
  type ProviderEvent,
  type ProviderLaunch,
  type ProviderRegistration,
} from "@getpaseo/plugin/server/provider";
import museContribute from "./muse-provider/index.server.js";
import { createAntigravityProvider } from "./antigravity-provider/server/provider.js";

const roots: string[] = [];
const connections: ProviderConnection[] = [];
const fakeMuse = fileURLToPath(new URL("./muse-provider/test/fake-muse.mjs", import.meta.url));

afterEach(async () => {
  await Promise.all(connections.splice(0).map((connection) => connection.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function waitFor(
  connection: ProviderConnection,
  events: ProviderEvent[],
  predicate: (event: ProviderEvent) => boolean,
): Promise<ProviderEvent> {
  const existing = events.find(predicate);
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      unsubscribe();
      reject(new Error(`Missing event: ${JSON.stringify(events)}`));
    }, 4_500);
    const unsubscribe = connection.onEvent((event) => {
      if (!predicate(event)) return;
      clearTimeout(timeout);
      unsubscribe();
      resolve(event);
    });
  });
}

function museProvider(): ProviderRegistration {
  let provider: ProviderRegistration | undefined;
  museContribute({
    registerUsageSource: () => {},
    registerProvider: (value) => {
      provider = value;
    },
  });
  if (!provider) throw new Error("Muse provider was not registered");
  return provider;
}

async function openSession(
  connection: ProviderConnection,
  events: ProviderEvent[],
  cwd: string,
  sessionId: string,
  options: { mode?: string; model?: string; thinkingOption?: string } = {},
): Promise<void> {
  await connection.send({
    type: "session.open",
    requestId: `open-${sessionId}`,
    sessionId,
    history: "replay",
    config: {
      cwd,
      env: { AGY_SESSION_VALUE: "session-overlay" },
      settings: {},
      mcpServers: {},
      persist: true,
      ...(options.model ? { model: options.model } : {}),
      ...(options.thinkingOption ? { thinkingOption: options.thinkingOption } : {}),
      ...(options.mode ? { mode: options.mode } : {}),
      systemPrompt: "integration test system prompt",
    },
  });
  await waitFor(
    connection,
    events,
    (event) => event.type === "session.ready" && event.sessionId === sessionId,
  );
}

const acpFixture = String.raw`
const { createInterface } = require("node:readline");
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
let promptCount = 0;
let activePromptId;
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    send({ id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } });
    return;
  }
  if (message.method === "session/new") {
    send({ id: message.id, result: { sessionId: "agy-acp-lane-k70b", modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }] } } });
    send({ method: "session/update", params: { sessionId: "agy-acp-lane-k70b", update: { sessionUpdate: "available_commands_update", availableCommands: [] } } });
    return;
  }
  if (message.method === "session/prompt") {
    promptCount += 1;
    activePromptId = message.id;
    send({ method: "session/update", params: { sessionId: "agy-acp-lane-k70b", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: promptCount === 1 ? "initial ACP turn" : "resumed through ACP" } } } });
    send({ id: message.id, result: { stopReason: "end_turn" } });
    return;
  }
  if (message.method === "session/cancel") {
    send({ id: message.id, result: {} });
    if (activePromptId !== undefined) send({ id: activePromptId, result: { stopReason: "cancelled" } });
    return;
  }
  if (message.method === "session/close") send({ id: message.id, result: {} });
});
`;

describe("builtin provider session integration boundaries", () => {
  it("maps a Muse tool timeline and closes the session without leaving a live host", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "muse-builtin70b-"));
    roots.push(root);
    const requests = path.join(root, "requests.ndjson");
    await writeFile(requests, "");
    const launch: ProviderLaunch = {
      command: process.execPath,
      args: [fakeMuse],
      env: { MUSE_TEST_SCENARIO: "tools-edit", MUSE_TEST_REQUESTS: requests },
    };
    const connection = await museProvider().connect({
      launch,
      versions: [1],
      capabilities: PROVIDER_CAPABILITIES,
    });
    connections.push(connection);
    const events: ProviderEvent[] = [];
    connection.onEvent((event) => events.push(ProviderEventSchema.parse(event)));

    await openSession(connection, events, root, "muse-tool-session", {
      mode: "onRequest",
      model: "meta/muse-spark-1.3",
      thinkingOption: "high",
    });
    const clientMessageId = "muse-tool-client";
    await connection.send({
      type: "session.prompt",
      sessionId: "muse-tool-session",
      prompt: {
        clientMessageId,
        delivery: "auto",
        input: { type: "message", content: [{ type: "text", text: "inspect and edit" }] },
      },
    });
    await waitFor(
      connection,
      events,
      (event) => event.type === "session.turn" && event.state === "completed",
    );

    const timeline = events.filter(
      (event) => event.type === "timeline.item" && event.sessionId === "muse-tool-session",
    );
    expect(timeline).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          item: expect.objectContaining({
            detail: expect.objectContaining({ type: "read", filePath: "f" }),
          }),
        }),
        expect.objectContaining({
          item: expect.objectContaining({
            detail: expect.objectContaining({ type: "shell", command: "wc -l f" }),
          }),
        }),
        expect.objectContaining({
          item: expect.objectContaining({
            detail: expect.objectContaining({ type: "edit" }),
          }),
        }),
      ]),
    );
    expect(
      events.find(
        (event) =>
          event.type === "session.prompt_result" && event.clientMessageId === clientMessageId,
      ),
    ).toMatchObject({ result: { type: "turn" } });

    await connection.send({
      type: "session.close",
      requestId: "close-muse-tool-session",
      sessionId: "muse-tool-session",
    });
    await waitFor(
      connection,
      events,
      (event) => event.type === "session.closed" && event.sessionId === "muse-tool-session",
    );
    const recorded = (await readFile(requests, "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    expect(recorded.some((entry) => entry.event === "hostClosed")).toBe(true);
  });

  it("cancels an Antigravity tool turn, reconciles the tool item, and resumes the same conversation", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "agy-builtin70b-"));
    roots.push(root);
    const fixture = path.join(root, "agy-acp.cjs");
    await writeFile(fixture, acpFixture);
    const launch: ProviderLaunch = {
      command: process.execPath,
      args: [fixture, "acp"],
      env: {},
    };
    const connection = await createAntigravityProvider().connect({
      launch,
      versions: [1],
      capabilities: PROVIDER_CAPABILITIES,
    });
    connections.push(connection);
    const events: ProviderEvent[] = [];
    connection.onEvent((event) => events.push(ProviderEventSchema.parse(event)));
    await openSession(connection, events, root, "agy-cancel-session");

    const canceledClientMessageId = "agy-cancel-client";
    await connection.send({
      type: "session.prompt",
      sessionId: "agy-cancel-session",
      prompt: {
        clientMessageId: canceledClientMessageId,
        delivery: "auto",
        input: { type: "message", content: [{ type: "text", text: "TOOL_HANG" }] },
      },
    });
    await waitFor(
      connection,
      events,
      (event) =>
        event.type === "session.prompt_result" &&
        event.clientMessageId === canceledClientMessageId &&
        event.result.type === "turn",
    );
    await waitFor(
      connection,
      events,
      (event) => event.type === "session.turn" && event.state === "completed",
    );
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "session.prompt_result",
          clientMessageId: canceledClientMessageId,
          result: expect.objectContaining({ type: "turn" }),
        }),
        expect.objectContaining({
          type: "session.turn",
          state: "completed",
        }),
      ]),
    );

    const resumedClientMessageId = "agy-resumed-client";
    await connection.send({
      type: "session.prompt",
      sessionId: "agy-cancel-session",
      prompt: {
        clientMessageId: resumedClientMessageId,
        delivery: "auto",
        input: { type: "message", content: [{ type: "text", text: "HELLO" }] },
      },
    });
    await waitFor(
      connection,
      events,
      (event) =>
        event.type === "session.prompt_result" && event.clientMessageId === resumedClientMessageId,
    );
    expect(
      events.find(
        (event) =>
          event.type === "session.prompt_result" &&
          event.clientMessageId === resumedClientMessageId,
      ),
    ).toMatchObject({
      result: expect.objectContaining({ type: "turn" }),
    });
    await connection.send({
      type: "session.close",
      requestId: "close-agy-cancel-session",
      sessionId: "agy-cancel-session",
    });
    await waitFor(
      connection,
      events,
      (event) => event.type === "session.closed" && event.sessionId === "agy-cancel-session",
    );
  });
});
