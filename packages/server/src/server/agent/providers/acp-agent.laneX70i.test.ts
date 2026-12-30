import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  ClientSideConnection,
  type Plan,
  type PromptResponse,
  type RequestPermissionRequest,
  type SessionUpdate,
} from "@agentclientprotocol/sdk";
import { createStub, asInternals } from "../../test-utils/class-mocks.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { ACPAgentSession } from "./acp-agent.js";
import type { AgentPersistenceHandle, AgentStreamEvent } from "../agent-sdk-types.js";
import type { ProcessTerminator, TreeKillTarget } from "../../../utils/tree-kill.js";

interface SessionCalls {
  cancel: ReturnType<typeof vi.fn>;
  closeSession: ReturnType<typeof vi.fn>;
}

interface SessionInternals {
  sessionId: string | null;
  connection: ClientSideConnection | null;
  child: ChildProcessWithoutNullStreams | null;
  agentCapabilities: { sessionCapabilities?: { close?: object } } | null;
}

function createSessionHarness(
  options: {
    handle?: AgentPersistenceHandle;
    terminate?: ProcessTerminator;
  } = {},
) {
  const child = createStub<ChildProcessWithoutNullStreams>({});
  const calls: SessionCalls = {
    cancel: vi.fn().mockResolvedValue(undefined),
    closeSession: vi.fn().mockResolvedValue(undefined),
  };
  const connection = createStub<ClientSideConnection>({
    prompt: vi.fn().mockResolvedValue({ stopReason: "end_turn" } satisfies PromptResponse),
    cancel: calls.cancel,
    unstable_closeSession: calls.closeSession,
  });
  const terminate: ProcessTerminator =
    options.terminate ?? (async (_target: TreeKillTarget) => "terminated");
  const session = new ACPAgentSession(
    { provider: "offline-acp", cwd: "/tmp/paseo-acp-lanex70i" },
    {
      provider: "offline-acp",
      logger: createTestLogger(),
      defaultCommand: ["offline-acp"],
      defaultModes: [],
      capabilities: {
        supportsStreaming: true,
        supportsSessionPersistence: true,
        supportsDynamicModes: true,
        supportsMcpServers: true,
        supportsReasoningStream: true,
        supportsToolInvocations: true,
      },
      ...(options.handle ? { handle: options.handle } : {}),
      terminateProcess: terminate,
    },
  );
  const internals = asInternals<SessionInternals>(session);
  internals.sessionId = options.handle?.sessionId ?? "session-lanex70i";
  internals.connection = connection;
  internals.child = child;
  internals.agentCapabilities = { sessionCapabilities: { close: {} } };
  return { session, calls, child };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("offline ACP session lifecycle", () => {
  test("publishes tool and plan updates and resolves a pending permission request", async () => {
    const { session } = createSessionHarness();
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));

    await session.sessionUpdate({
      sessionId: "session-lanex70i",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "tool-1",
        title: "Inspect files",
        kind: "search",
        status: "in_progress",
        rawInput: { query: "ACP" },
      } as SessionUpdate,
    });
    const plan: Plan = {
      entries: [
        { content: "Inspect files", priority: "high", status: "completed" },
        { content: "Summarize findings", priority: "medium", status: "in_progress" },
      ],
    };
    await session.sessionUpdate({
      sessionId: "session-lanex70i",
      update: { sessionUpdate: "plan", ...plan } as SessionUpdate,
    });

    const permission = session.requestPermission({
      sessionId: "session-lanex70i",
      toolCall: {
        toolCallId: "tool-2",
        title: "Write summary",
        kind: "edit",
        status: "pending",
      },
      options: [
        { optionId: "allow-once", name: "Allow", kind: "allow_once" },
        { optionId: "reject-once", name: "Reject", kind: "reject_once" },
      ],
    } satisfies RequestPermissionRequest);
    await Promise.resolve();
    const requested = events.find((event) => event.type === "permission_requested");
    if (requested?.type !== "permission_requested") throw new Error("Missing permission request");
    await session.respondToPermission(requested.request.id, { behavior: "allow" });

    expect(events.filter((event) => event.type === "timeline")).toEqual([
      expect.objectContaining({
        type: "timeline",
        item: expect.objectContaining({
          type: "tool_call",
          callId: "tool-1",
          name: "search",
          status: "running",
        }),
      }),
      {
        type: "timeline",
        provider: "offline-acp",
        turnId: undefined,
        item: {
          type: "todo",
          items: [
            { text: "Inspect files", completed: true, status: "completed" },
            { text: "Summarize findings", completed: false, status: "in_progress" },
          ],
        },
      },
    ]);
    await expect(permission).resolves.toEqual({
      outcome: { outcome: "selected", optionId: "allow-once" },
    });
  });

  test("closes an injected ACP session once and terminates its process after close-session failure", async () => {
    const terminated: TreeKillTarget[] = [];
    const { session, calls, child } = createSessionHarness({
      terminate: async (target) => {
        terminated.push(target);
        return "terminated";
      },
    });
    calls.closeSession.mockRejectedValueOnce(new Error("close request failed"));

    await session.close();
    await session.close();

    expect(calls.closeSession).toHaveBeenCalledExactlyOnceWith({ sessionId: "session-lanex70i" });
    expect(calls.cancel).not.toHaveBeenCalled();
    expect(terminated).toEqual([child]);
  });
});
