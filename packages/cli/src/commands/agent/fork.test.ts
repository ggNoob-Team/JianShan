import { describe, expect, it } from "vitest";
import {
  forkAgentAtBoundary,
  resolveLatestAssistantBoundary,
  type AgentForkClient,
} from "./fork.js";

function sourceAgent() {
  return {
    id: "agent-source",
    provider: "codex" as const,
    cwd: "/repo",
    workspaceId: "ws-1",
    title: "Source agent",
    model: "deepseek-flash",
    currentModeId: "full-access",
    effectiveThinkingOptionId: "high",
    labels: {},
    runtimeInfo: { provider: "codex" as const, sessionId: "session-1", model: "deepseek-flash" },
  };
}

function createClient() {
  const created: unknown[] = [];
  const client: AgentForkClient = {
    getLastServerInfoMessage: () => ({ serverId: "server-1" }),
    fetchAgent: async () => ({ agent: sourceAgent() as never, project: null }),
    fetchAgentTimeline: async () =>
      ({
        epoch: "timeline-1",
        entries: [
          {
            item: { type: "user_message", text: "old", messageId: "user-1" },
            seqStart: 1,
            seqEnd: 1,
          },
          {
            item: { type: "assistant_message", text: "latest", messageId: "assistant-9" },
            seqStart: 2,
            seqEnd: 2,
          },
        ],
      }) as never,
    buildAgentForkContext: async () => ({
      agentId: "agent-source",
      attachment: {
        type: "text",
        mimeType: "text/plain",
        contextKind: "chat_history",
        title: "Chat history",
        text: "history",
      },
      itemCount: 2,
      boundaryMessageId: "assistant-9",
      boundaryCursor: { epoch: "timeline-1", seq: 2 },
      error: null,
    }),
    createAgent: async (options) => {
      created.push(options);
      return { id: "agent-fork", title: "Fork source", workspaceId: "ws-1" } as never;
    },
  };
  return { client, created };
}

describe("resolveLatestAssistantBoundary", () => {
  it("uses the latest assistant message and matching timeline cursor", async () => {
    const { client } = createClient();
    const boundary = await resolveLatestAssistantBoundary(client, "agent-source");
    expect(boundary).toEqual({
      boundaryMessageId: "assistant-9",
      boundaryCursor: { epoch: "timeline-1", seq: 2 },
    });
  });
});

describe("forkAgentAtBoundary", () => {
  it("returns a durable snapshot without creating an agent", async () => {
    const { client, created } = createClient();
    const result = await forkAgentAtBoundary(client, "agent-source", { snapshotOnly: true });
    expect(result).toMatchObject({
      sourceAgentId: "agent-source",
      serverId: "server-1",
      itemCount: 2,
      boundaryMessageId: "assistant-9",
      boundaryCursor: { epoch: "timeline-1", seq: 2 },
      context: "history",
    });
    expect(result.agentId).toBeUndefined();
    expect(created).toEqual([]);
  });

  it("creates a new agent branch with chat history and a deep link", async () => {
    const { client, created } = createClient();
    const result = await forkAgentAtBoundary(client, "agent-source", { title: "Branch title" });
    expect(result).toMatchObject({
      sourceAgentId: "agent-source",
      agentId: "agent-fork",
      workspaceId: "ws-1",
      serverId: "server-1",
      deepLink: "paseo://h/server-1/agent/agent-fork",
    });
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      provider: "codex",
      cwd: "/repo",
      workspaceId: "ws-1",
      title: "Branch title",
      modeId: "full-access",
      model: "deepseek-flash",
      thinkingOptionId: "high",
      attachments: [
        { type: "text", contextKind: "chat_history", title: "Chat history", text: "history" },
      ],
    });
  });
});
