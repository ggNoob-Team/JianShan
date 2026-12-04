import { describe, expect, it, vi } from "vitest";
import {
  buildDreamEvolutionHttpUrl,
  DreamEvolutionService,
  parseDreamTaskIdFromWorkspaceName,
} from "./evolution.js";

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

describe("buildDreamEvolutionHttpUrl", () => {
  it("builds the myAgents evolution endpoint with pagination and heartbeat filters", () => {
    const url = buildDreamEvolutionHttpUrl("https://myagents.zxyz.app/", "DREAM-1", {
      workspaceName: null,
      agentId: "agent-1",
      page: 2,
      pageSize: 40,
      includeHeartbeats: true,
    });
    expect(url).toBe(
      "https://myagents.zxyz.app/api/dream/DREAM-1/evolution?include_heartbeats=true&page=2&page_size=40",
    );
  });
});

describe("DreamEvolutionService", () => {
  it("forks a node through the myAgents MCP dream_fork tool", async () => {
    const fork = {
      task: snapshot.task,
      fork: {
        source_node_id: "node-1",
        branch_id: "DREAM-20261201000000-abcdef12:branch-2",
        old_agent_id: "agent-run",
        new_agent_id: "agent-fork",
        status: "ready",
        workspace_id: "workspace-1",
        server_id: "server-1",
        deep_link: "paseo://h/server-1/agent/agent-fork",
      },
    };
    const callTool = vi.fn(async () => textResult(fork));
    const close = vi.fn(async () => undefined);
    const service = new DreamEvolutionService(async () => ({ callTool, close }));

    await expect(
      service.fork(
        {
          workspaceName: "dream/dream-20261201000000-abcdef12",
          agentId: "agent-run",
          page: 0,
          pageSize: 50,
          includeHeartbeats: false,
        },
        "node-1",
      ),
    ).resolves.toEqual(fork.fork);

    expect(callTool).toHaveBeenCalledWith("dream_fork", {
      task_id: "DREAM-20261201000000-abcdef12",
      node_id: "node-1",
    });
    expect(close).toHaveBeenCalledOnce();
  });

  it("uses the workspace task id directly without listing tasks", async () => {
    const callTool = vi.fn(async () => textResult(snapshot));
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

    expect(callTool).toHaveBeenCalledOnce();
    expect(callTool).toHaveBeenCalledWith("dream_evolution", {
      task_id: "DREAM-20261201000000-abcdef12",
      page: 2,
      page_size: 40,
      include_heartbeats: true,
    });
    expect(close).toHaveBeenCalledOnce();
  });

  it("matches judge conversations when the workspace does not encode a task id", async () => {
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
  });

  it("falls back to the myAgents HTTP API when the installed MCP is stale", async () => {
    const close = vi.fn(async () => undefined);
    const fallback = vi.fn(async () => snapshot);
    const service = new DreamEvolutionService(
      async () => ({
        callTool: async () => {
          throw new Error("未知工具动作: dream_evolution");
        },
        close,
      }),
      fallback,
    );

    await expect(
      service.get({
        workspaceName: "dream/dream-20261201000000-abcdef12",
        agentId: "agent-run",
        page: 3,
        pageSize: 24,
        includeHeartbeats: true,
      }),
    ).resolves.toMatchObject({ task: { id: "DREAM-20261201000000-abcdef12" } });

    expect(fallback).toHaveBeenCalledWith("DREAM-20261201000000-abcdef12", {
      workspaceName: "dream/dream-20261201000000-abcdef12",
      agentId: "agent-run",
      page: 3,
      pageSize: 24,
      includeHeartbeats: true,
    });
    expect(close).toHaveBeenCalledOnce();
  });

  it("falls back when the MCP process cannot start", async () => {
    const fallback = vi.fn(async () => snapshot);
    const service = new DreamEvolutionService(async () => {
      throw new Error("spawn myagents-mcp ENOENT");
    }, fallback);

    await expect(
      service.get({
        workspaceName: "dream/dream-20261201000000-abcdef12",
        agentId: "agent-run",
        page: 0,
        pageSize: 50,
        includeHeartbeats: false,
      }),
    ).resolves.toMatchObject({ task: { id: "DREAM-20261201000000-abcdef12" } });
    expect(fallback).toHaveBeenCalledOnce();
  });

  it("reports both MCP and HTTP failures", async () => {
    const service = new DreamEvolutionService(
      async () => ({
        callTool: async () => {
          throw new Error("未知工具动作: dream_evolution");
        },
        close: async () => undefined,
      }),
      async () => {
        throw new Error("HTTP 503");
      },
    );

    await expect(
      service.get({
        workspaceName: "dream/dream-20261201000000-abcdef12",
        agentId: "agent-run",
        page: 0,
        pageSize: 50,
        includeHeartbeats: false,
      }),
    ).rejects.toThrow("HTTP 503");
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
