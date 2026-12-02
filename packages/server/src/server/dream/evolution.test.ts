import { describe, expect, it, vi } from "vitest";
import { DreamEvolutionService, parseDreamTaskIdFromWorkspaceName } from "./evolution.js";

const snapshot = {
  task: {
    id: "DREAM-20261201000000-abcdef12",
    title: "Build the evolution graph",
    goal: "Show every recorded round.",
    direction: "Keep the graph readable.",
    status: "running",
    current_round: 42,
    updated_at: "2026-12-01T08:00:00.000000+00:00",
  },
  nodes: [],
  context_nodes: [],
  edges: [],
  pagination: {
    page: 0,
    page_size: 50,
    total_nodes: 0,
    total_pages: 0,
    start: 0,
    end: 0,
    has_older: false,
    has_newer: false,
  },
  generated_at: "2026-12-01T08:00:01.000000+00:00",
};

function textResult(value: unknown) {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

describe("parseDreamTaskIdFromWorkspaceName", () => {
  it("recovers the task id from a myAgents dream worktree branch", () => {
    expect(parseDreamTaskIdFromWorkspaceName("dream/dream-20261201000000-abcdef12")).toBe(
      "DREAM-20261201000000-abcdef12",
    );
  });

  it("ignores custom worktree slugs and ordinary branches", () => {
    expect(parseDreamTaskIdFromWorkspaceName("dream/custom-ranking-ui")).toBeNull();
    expect(parseDreamTaskIdFromWorkspaceName("main")).toBeNull();
  });
});

describe("DreamEvolutionService", () => {
  it("matches the agent tab to the task's run agent", async () => {
    const callTool = vi.fn(async (name: string) => {
      if (name === "dream_list") {
        return textResult([
          {
            id: "DREAM-20261201000000-abcdef12",
            run: { agent_id: "agent-run" },
            judge_agent_id: "agent-judge",
          },
        ]);
      }
      return textResult(snapshot);
    });
    const close = vi.fn(async () => undefined);
    const service = new DreamEvolutionService(async () => ({ callTool, close }));

    await expect(
      service.get({
        workspaceName: "dream/dream-20261201000000-abcdef12",
        agentId: "agent-run",
        page: 2,
        pageSize: 40,
        includeHeartbeats: true,
      }),
    ).resolves.toMatchObject({ task: { id: "DREAM-20261201000000-abcdef12" } });

    expect(callTool).toHaveBeenNthCalledWith(2, "dream_evolution", {
      task_id: "DREAM-20261201000000-abcdef12",
      page: 2,
      page_size: 40,
      include_heartbeats: true,
    });
    expect(close).toHaveBeenCalledOnce();
  });

  it("matches judge conversations and falls back to the workspace task id when needed", async () => {
    const callTool = vi.fn(async (name: string) => {
      if (name === "dream_list") {
        return {
          structuredContent: [
            {
              id: "DREAM-20261201000000-abcdef12",
              run: { agent_id: "agent-run" },
              judge_agent_id: "agent-judge",
            },
          ],
        };
      }
      return { structuredContent: snapshot };
    });
    const service = new DreamEvolutionService(async () => ({
      callTool,
      close: async () => undefined,
    }));

    await expect(
      service.get({
        workspaceName: "dream/custom-worktree",
        agentId: "agent-judge",
        page: 0,
        pageSize: 50,
        includeHeartbeats: false,
      }),
    ).resolves.toMatchObject({ task: { id: "DREAM-20261201000000-abcdef12" } });

    callTool.mockImplementationOnce(async () => textResult([]));
    await expect(
      service.get({
        workspaceName: "dream/dream-20261201000000-abcdef12",
        agentId: "archived-agent",
        page: 0,
        pageSize: 50,
        includeHeartbeats: false,
      }),
    ).resolves.toMatchObject({ task: { id: "DREAM-20261201000000-abcdef12" } });
  });

  it("reports when the conversation has no Dream task", async () => {
    const service = new DreamEvolutionService(async () => ({
      callTool: async () => textResult([]),
      close: async () => undefined,
    }));

    await expect(
      service.get({
        workspaceName: "dream/custom-worktree",
        agentId: "agent-unlinked",
        page: 0,
        pageSize: 50,
        includeHeartbeats: false,
      }),
    ).rejects.toThrow("未找到与该会话关联的筑梦任务");
  });

  it("closes the MCP connection when the evolution read fails", async () => {
    const close = vi.fn(async () => undefined);
    const service = new DreamEvolutionService(async () => ({
      callTool: async (name: string) => {
        if (name === "dream_list") {
          return textResult([
            {
              id: "DREAM-20261201000000-abcdef12",
              run: { agent_id: "agent-run" },
            },
          ]);
        }
        throw new Error("MCP unavailable");
      },
      close,
    }));

    await expect(
      service.get({
        workspaceName: null,
        agentId: "agent-run",
        page: 0,
        pageSize: 50,
        includeHeartbeats: false,
      }),
    ).rejects.toThrow("MCP unavailable");
    expect(close).toHaveBeenCalledOnce();
  });
});
