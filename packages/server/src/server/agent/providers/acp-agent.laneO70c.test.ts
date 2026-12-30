import { readFile, writeFile } from "node:fs/promises";
import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import path from "node:path";

import { describe, expect, test } from "vitest";

import { createTestLogger } from "../../../test-utils/test-logger.js";
import type { AgentSession, AgentStreamEvent } from "../agent-sdk-types.js";
import { GenericACPAgentClient } from "./generic-acp-agent.js";

type TurnCompletedEvent = Extract<AgentStreamEvent, { type: "turn_completed" }>;
type TurnCanceledEvent = Extract<AgentStreamEvent, { type: "turn_canceled" }>;
type PermissionRequestedEvent = Extract<AgentStreamEvent, { type: "permission_requested" }>;

const fakeAgentScript = `
const fs = require("node:fs");
const readline = require("node:readline");

const mode = process.argv[2];
const closeTracePath = process.argv[3];
const toolPath = process.argv[4];
const terminalCommand = process.argv[5];
const toolTrace = {};
let terminalId = null;
const rl = readline.createInterface({ input: process.stdin });
let promptCount = 0;
let pendingPromptId = null;
let permissionAnswered = false;

function write(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
}

function update(sessionId, update) {
  write({ method: "session/update", params: { sessionId, update } });
}

rl.on("line", (line) => {
  const message = JSON.parse(line);

  if (message.method === "initialize") {
    write({
      id: message.id,
      result: {
        protocolVersion: message.params?.protocolVersion ?? 1,
        agentCapabilities: { sessionCapabilities: { close: {} } },
      },
    });
    return;
  }

  if (message.method === "session/new") {
    write({ id: message.id, result: { sessionId: "session-1" } });
    return;
  }

  if (message.method === undefined && message.id === "permission-1") {
    permissionAnswered = message.result?.outcome?.outcome === "selected";
    if (permissionAnswered) {
      const sessionId = "session-1";
      update(sessionId, {
        sessionUpdate: "agent_message_chunk",
        messageId: "assistant-approved",
        content: { type: "text", text: "approved" },
      });
      write({ id: pendingPromptId, result: { stopReason: "end_turn" } });
    }
    return;
  }

  if (message.method === undefined && message.id === "write-1") {
    toolTrace.write = message.result;
    write({
      id: "read-1",
      method: "fs/read_text_file",
      params: { sessionId: "session-1", path: toolPath, line: 2, limit: 1 },
    });
    return;
  }

  if (message.method === undefined && message.id === "read-1") {
    toolTrace.read = message.result;
    write({
      id: "terminal-create-1",
      method: "terminal/create",
      params: {
        sessionId: "session-1",
        command: terminalCommand,
        args: ["-e", "process.stdout.write('terminal-output')"],
      },
    });
    return;
  }

  if (message.method === undefined && message.id === "terminal-create-1") {
    terminalId = message.result.terminalId;
    toolTrace.create = { acknowledged: true };
    write({
      id: "terminal-wait-1",
      method: "terminal/wait_for_exit",
      params: { sessionId: "session-1", terminalId },
    });
    return;
  }

  if (message.method === undefined && message.id === "terminal-wait-1") {
    toolTrace.wait = message.result;
    write({
      id: "terminal-output-1",
      method: "terminal/output",
      params: { sessionId: "session-1", terminalId },
    });
    return;
  }

  if (message.method === undefined && message.id === "terminal-output-1") {
    toolTrace.output = message.result;
    write({
      id: "terminal-release-1",
      method: "terminal/release",
      params: { sessionId: "session-1", terminalId },
    });
    return;
  }

  if (message.method === undefined && message.id === "terminal-release-1") {
    fs.writeFileSync(closeTracePath + ".tools", JSON.stringify(toolTrace));
    write({ id: pendingPromptId, error: { code: -32001, message: "offline ACP failure" } });
    pendingPromptId = null;
    return;
  }

  if (message.method === "session/cancel") {
    write({ id: message.id, result: {} });
    if (pendingPromptId !== null) {
      write({ id: pendingPromptId, result: { stopReason: "cancelled" } });
      pendingPromptId = null;
    }
    return;
  }

  if (message.method === "session/close") {
    if (closeTracePath) fs.writeFileSync(closeTracePath, JSON.stringify(message.params));
    write({ id: message.id, result: {} });
    return;
  }

  if (message.method === "session/prompt") {
    promptCount += 1;
    pendingPromptId = message.id;
    const sessionId = message.params.sessionId;

    if (mode === "events") {
      update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "tool-1",
        title: "Run tests",
        kind: "execute",
        status: "pending",
      });
      update(sessionId, {
        sessionUpdate: "agent_message_chunk",
        messageId: "assistant-1",
        content: { type: "text", text: "tool finished" },
      });
      update(sessionId, { sessionUpdate: "usage_update", used: 25, size: 100 });
      update(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "tool-1",
        status: "completed",
      });
      write({
        id: message.id,
        result: {
          stopReason: "end_turn",
          usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 },
        },
      });
      pendingPromptId = null;
      return;
    }

    if (mode === "permission" && promptCount === 1) {
      update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "tool-permission",
        title: "Edit file",
        kind: "edit",
        status: "pending",
      });
      write({
        id: "permission-1",
        method: "session/request_permission",
        params: {
          sessionId,
          toolCall: {
            toolCallId: "tool-permission",
            title: "Edit file",
            kind: "edit",
            status: "pending",
          },
          options: [
            { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
            { optionId: "reject-once", name: "Reject once", kind: "reject_once" },
          ],
        },
      });
      return;
    }

    if (mode === "cancel" && promptCount === 1) return;

    if (mode === "cancel") {
      update(sessionId, {
        sessionUpdate: "agent_message_chunk",
        messageId: "assistant-recovered",
        content: { type: "text", text: "recovered" },
      });
      write({ id: message.id, result: { stopReason: "end_turn" } });
      pendingPromptId = null;
      return;
    }

    if (mode === "failure") {
      write({
        id: "write-1",
        method: "fs/write_text_file",
        params: { sessionId, path: toolPath, content: "a\\nb\\nc" },
      });
      return;
    }
  }

  if (message.id !== undefined) write({ id: message.id, result: {} });
});
`;

function collectEvents(session: AgentSession): AgentStreamEvent[] {
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));
  return events;
}

function waitForTurnCompleted(session: AgentSession): Promise<TurnCompletedEvent> {
  return new Promise((resolve) => {
    session.subscribe((event) => {
      if (event.type === "turn_completed") resolve(event);
    });
  });
}

function waitForTurnCanceled(session: AgentSession): Promise<TurnCanceledEvent> {
  return new Promise((resolve) => {
    session.subscribe((event) => {
      if (event.type === "turn_canceled") resolve(event);
    });
  });
}

function waitForPermission(session: AgentSession): Promise<PermissionRequestedEvent> {
  return new Promise((resolve) => {
    session.subscribe((event) => {
      if (event.type === "permission_requested") resolve(event);
    });
  });
}

async function withOfflineACPAgent(
  mode: "events" | "permission" | "cancel" | "failure",
  run: (command: [string, ...string[]], cwd: string, closeTracePath: string) => Promise<void>,
): Promise<void> {
  const testDir = await createTempDir("paseo-acp-lane-o70c-", { cleanup: "manual" });
  const scriptPath = path.join(testDir, "offline-acp-agent.cjs");
  const closeTracePath = path.join(testDir, "close-trace.json");
  await writeFile(scriptPath, fakeAgentScript, "utf8");
  try {
    await run([process.execPath, scriptPath, mode, closeTracePath], testDir, closeTracePath);
  } finally {
    await removeTempDir(testDir);
  }
}

describe("offline ACP session lane O70c", () => {
  test("translates tool, assistant, usage, and completed-turn events from ACP", async () => {
    await withOfflineACPAgent("events", async (command, cwd) => {
      const client = new GenericACPAgentClient({ logger: createTestLogger(), command });
      const session = await client.createSession({ provider: "acp", cwd });
      try {
        const events = collectEvents(session);
        const completed = waitForTurnCompleted(session);
        const started = await session.startTurn("run checks", { clientMessageId: "message-1" });
        const completedEvent = await completed;

        expect(session.id).toBe("session-1");
        expect(completedEvent).toMatchObject({
          type: "turn_completed",
          provider: "acp",
          turnId: started.turnId,
          usage: { inputTokens: 3, outputTokens: 4 },
        });
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "timeline",
            turnId: started.turnId,
            item: {
              type: "user_message",
              text: "run checks",
              messageId: "message-1",
              clientMessageId: "message-1",
            },
          }),
        );
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "timeline",
            turnId: started.turnId,
            item: expect.objectContaining({
              type: "tool_call",
              callId: "tool-1",
              name: "execute",
              status: "completed",
              error: null,
            }),
          }),
        );
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "timeline",
            item: { type: "assistant_message", text: "tool finished", messageId: "assistant-1" },
          }),
        );
        expect(events).toContainEqual({
          type: "usage_updated",
          provider: "acp",
          usage: { contextWindowMaxTokens: 100, contextWindowUsedTokens: 25 },
          turnId: started.turnId,
        });
      } finally {
        await session.close();
      }
    });
  });

  test("round-trips a real ACP permission request and resolves the turn", async () => {
    await withOfflineACPAgent("permission", async (command, cwd) => {
      const client = new GenericACPAgentClient({ logger: createTestLogger(), command });
      const session = await client.createSession({ provider: "acp", cwd });
      try {
        const events = collectEvents(session);
        const permission = waitForPermission(session);
        const completed = waitForTurnCompleted(session);
        await session.startTurn("edit the file");
        const requested = await permission;

        expect(requested.request.actions).toEqual([
          { id: "allow-once", label: "Allow once", behavior: "allow" },
          { id: "reject-once", label: "Reject once", behavior: "deny" },
        ]);
        await session.respondToPermission(requested.request.id, {
          behavior: "allow",
          selectedActionId: "allow-once",
        });
        const completedEvent = await completed;

        expect(completedEvent.type).toBe("turn_completed");
        expect(session.getPendingPermissions()).toEqual([]);
        expect(collectAssistantText(events)).toBe("approved");
      } finally {
        await session.close();
      }
    });
  });

  test("cancels an in-flight ACP turn and recovers on the next prompt", async () => {
    await withOfflineACPAgent("cancel", async (command, cwd) => {
      const client = new GenericACPAgentClient({ logger: createTestLogger(), command });
      const session = await client.createSession({ provider: "acp", cwd });
      try {
        const events = collectEvents(session);
        const canceled = waitForTurnCanceled(session);
        await session.startTurn("cancel this");
        await session.interrupt();
        await expect(canceled).resolves.toMatchObject({
          type: "turn_canceled",
          reason: "Interrupted",
        });

        const completed = waitForTurnCompleted(session);
        await session.startTurn("try again");
        await completed;
        expect(collectAssistantText(events)).toBe("recovered");
      } finally {
        await session.close();
      }
    });
  });

  test("serves file and terminal tools offline and records ACP close cleanup", async () => {
    await withOfflineACPAgent("failure", async (command, cwd, closeTracePath) => {
      const filePath = path.join(cwd, "nested", "note.txt");
      const toolCommand: [string, ...string[]] = [...command, filePath, process.execPath];
      const client = new GenericACPAgentClient({
        logger: createTestLogger(),
        command: toolCommand,
      });
      const session = await client.createSession({
        provider: "acp",
        cwd,
        providerOptions: {
          clientCapabilities: {
            fs: { readTextFile: true, writeTextFile: true },
            terminal: true,
          },
        },
      });
      try {
        const failed = waitForTurnFailure(session);
        await session.startTurn("fail deterministically");
        await expect(failed).resolves.toMatchObject({
          type: "turn_failed",
          error: "offline ACP failure",
          code: "-32001",
        });
      } finally {
        await session.close();
        await session.close();
      }
      await expect(readFile(`${closeTracePath}.tools`, "utf8")).resolves.toBe(
        JSON.stringify({
          write: {},
          read: { content: "b" },
          create: { acknowledged: true },
          wait: { exitCode: 0, signal: null },
          output: {
            output: "terminal-output",
            truncated: false,
            exitStatus: { exitCode: 0, signal: null },
          },
        }),
      );
      await expect(readFile(closeTracePath, "utf8")).resolves.toBe(
        JSON.stringify({ sessionId: "session-1" }),
      );
    });
  });
});

function collectAssistantText(events: AgentStreamEvent[]): string {
  return events
    .flatMap((event) => {
      if (event.type !== "timeline" || event.item.type !== "assistant_message") {
        return [];
      }
      return [event.item.text];
    })
    .join("");
}

function waitForTurnFailure(
  session: AgentSession,
): Promise<Extract<AgentStreamEvent, { type: "turn_failed" }>> {
  return new Promise((resolve) => {
    session.subscribe((event) => {
      if (event.type === "turn_failed") resolve(event);
    });
  });
}
