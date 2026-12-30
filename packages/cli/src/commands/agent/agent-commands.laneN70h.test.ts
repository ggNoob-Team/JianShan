import { describe, expect, it, vi } from "vitest";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { createFollowTranscriptWriter, formatAgentActivityTranscript } from "./logs.js";
import {
  forkAgentAtBoundary,
  resolveLatestAssistantBoundary,
  type AgentForkClient,
} from "./fork.js";

function transcript(items: readonly AgentTimelineItem[]): string {
  let output = "";
  const writer = createFollowTranscriptWriter((chunk) => {
    output += chunk;
  });
  for (const item of items) writer.push(item);
  writer.end();
  return output;
}

describe("agent logs follow transcript", () => {
  it("keeps fragmented assistant and reasoning output equivalent to one-shot formatting", () => {
    const items: AgentTimelineItem[] = [
      { type: "reasoning", text: "inspect " },
      { type: "reasoning", text: "the tree" },
      { type: "assistant_message", text: "status", messageId: "m1" },
      { type: "assistant_message", text: " and diff", messageId: "m1" },
      { type: "error", message: "offline warning" },
      { type: "assistant_message", text: "done", messageId: "m2" },
    ];
    expect(transcript(items).trimEnd()).toBe(formatAgentActivityTranscript(items));
  });

  it("separates message ids and filters hidden event types without losing reasoning blocks", () => {
    let output = "";
    const writer = createFollowTranscriptWriter((chunk) => {
      output += chunk;
    }, "reasoning");
    writer.push({ type: "reasoning", text: "first" });
    writer.push({
      type: "tool_call",
      callId: "c1",
      name: "local",
      status: "completed",
      error: null,
      detail: { type: "unknown", input: "x", output: "y" },
    });
    writer.push({ type: "reasoning", text: "second" });
    writer.end();
    expect(output).toBe("[Thought] first\n[Thought] second\n");
  });
});

describe("agent fork boundaries", () => {
  function source(overrides: Partial<AgentSnapshotPayload> = {}): AgentSnapshotPayload {
    return {
      id: "agent-source",
      workspaceId: "workspace-1",
      provider: "codex",
      cwd: "/offline/repo",
      title: "Source",
      status: "idle",
      archivedAt: null,
      createdAt: "2026-12-28T00:00:00.000Z",
      updatedAt: "2026-12-28T00:00:01.000Z",
      labels: {},
      model: "model-1",
      lastUserMessageAt: null,
      currentModeId: null,
      availableModes: [],
      pendingPermissions: [],
      persistence: null,
      runtimeInfo: {
        provider: "codex",
        sessionId: "session-1",
        model: "model-1",
      },
      capabilities: {
        supportsStreaming: true,
        supportsSessionPersistence: true,
        supportsDynamicModes: true,
        supportsMcpServers: false,
        supportsReasoningStream: true,
        supportsToolInvocations: true,
      },
      ...overrides,
    };
  }

  it("selects the latest assistant boundary and forwards cursor context", async () => {
    const client: AgentForkClient = {
      getLastServerInfoMessage: () => ({ serverId: "server-1" }),
      fetchAgent: async () => ({ agent: source(), project: null }),
      fetchAgentTimeline: async () => ({
        requestId: "timeline-request",
        agentId: "agent-source",
        agent: null,
        direction: "tail" as const,
        projection: "projected" as const,
        epoch: "epoch-7",
        reset: false,
        staleCursor: false,
        gap: false,
        window: { minSeq: 1, maxSeq: 8, nextSeq: 9 },
        startCursor: null,
        endCursor: null,
        hasOlder: false,
        hasNewer: false,
        error: null,
        entries: [
          {
            provider: "codex",
            timestamp: "2026-12-28T00:00:00.000Z",
            seqStart: 1,
            seqEnd: 2,
            sourceSeqRanges: [{ startSeq: 1, endSeq: 2 }],
            collapsed: [],
            item: { type: "assistant_message", text: "old", messageId: "m-old" },
          },
          {
            provider: "codex",
            timestamp: "2026-12-28T00:00:01.000Z",
            seqStart: 3,
            seqEnd: 4,
            sourceSeqRanges: [{ startSeq: 3, endSeq: 4 }],
            collapsed: [],
            item: {
              type: "tool_call",
              callId: "c",
              name: "tool",
              status: "completed",
              error: null,
              detail: { type: "unknown", input: "", output: "" },
            },
          },
          {
            provider: "codex",
            timestamp: "2026-12-28T00:00:02.000Z",
            seqStart: 5,
            seqEnd: 8,
            sourceSeqRanges: [{ startSeq: 5, endSeq: 8 }],
            collapsed: [],
            item: { type: "assistant_message", text: "new", messageId: "m-new" },
          },
        ],
      }),
      buildAgentForkContext: vi.fn(async (_id, options) => ({
        requestId: "fork-request",
        agentId: "agent-source",
        itemCount: 3,
        boundaryMessageId: options.boundaryMessageId ?? null,
        boundaryCursor: options.boundaryCursor ?? null,
        attachment: {
          type: "text" as const,
          text: "context text",
          mimeType: "text/plain" as const,
        },
        error: null,
      })),
      createAgent: vi.fn(async () => source({ id: "agent-fork", workspaceId: "workspace-fork" })),
    };
    await expect(resolveLatestAssistantBoundary(client, "agent-source")).resolves.toEqual({
      boundaryMessageId: "m-new",
      boundaryCursor: { epoch: "epoch-7", seq: 8 },
    });
    const result = await forkAgentAtBoundary(client, "agent-source", { snapshotOnly: true });
    expect(result).toMatchObject({
      sourceAgentId: "agent-source",
      serverId: "server-1",
      context: "context text",
      boundaryMessageId: "m-new",
    });
    expect(client.createAgent).not.toHaveBeenCalled();
  });

  it("creates a fork with explicit boundary, inherited source settings, and a deep link", async () => {
    const createAgent = vi.fn(async () =>
      source({ id: "agent-fork", workspaceId: "workspace-fork" }),
    );
    const client: AgentForkClient = {
      getLastServerInfoMessage: () => ({ serverId: "server/one" }),
      fetchAgent: async () => ({ agent: source(), project: null }),
      fetchAgentTimeline: async () => ({
        requestId: "unused",
        agentId: "agent-source",
        agent: null,
        direction: "tail" as const,
        projection: "projected" as const,
        epoch: "unused",
        reset: false,
        staleCursor: false,
        gap: false,
        window: { minSeq: 0, maxSeq: 0, nextSeq: 0 },
        startCursor: null,
        endCursor: null,
        hasOlder: false,
        hasNewer: false,
        entries: [],
        error: null,
      }),
      buildAgentForkContext: async () => ({
        requestId: "fork-request",
        agentId: "agent-source",
        itemCount: 5,
        boundaryMessageId: "m-explicit",
        boundaryCursor: { epoch: "epoch-2", seq: 9 },
        attachment: {
          type: "text" as const,
          text: "fork context",
          mimeType: "text/plain" as const,
        },
        error: null,
      }),
      createAgent,
    };
    const result = await forkAgentAtBoundary(client, "agent-source", {
      boundaryMessageId: "m-explicit",
      title: "Branch title",
      prompt: "Continue carefully",
    });
    expect(result).toMatchObject({
      agentId: "agent-fork",
      workspaceId: "workspace-fork",
      deepLink: "paseo://h/server%2Fone/agent/agent-fork",
    });
    expect(createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "codex",
        cwd: "/offline/repo",
        title: "Branch title",
        model: "model-1",
        initialPrompt: "Continue carefully",
        attachments: [{ type: "text", text: "fork context", mimeType: "text/plain" }],
      }),
    );
  });
});
