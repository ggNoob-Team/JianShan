import { describe, expect, it, vi } from "vitest";
import type {
  DreamDirectionSnapshot,
  DreamEvolutionFork,
  DreamEvolutionSnapshot,
} from "@getpaseo/protocol/dream-evolution";
import {
  DreamEvolutionService,
  parseDreamTaskIdFromWorkspaceName,
  type DreamEvolutionMcpConnection,
  type DreamEvolutionQuery,
} from "./evolution.js";

function evolutionSnapshot(taskId = "DREAM-20270101000000-abcd1234"): DreamEvolutionSnapshot {
  return {
    task: {
      id: taskId,
      title: "Synthetic dream",
      goal: "Test recovery",
      direction: "forward",
      status: "running",
      current_round: 1,
      updated_at: "2027-01-01T00:00:00.000Z",
    },
    nodes: [],
    context_nodes: [],
    edges: [],
    pagination: {
      page: 0,
      page_size: 20,
      total_nodes: 0,
      total_pages: 0,
      start: 0,
      end: 0,
      has_older: false,
      has_newer: false,
    },
    generated_at: "2027-01-01T00:00:00.000Z",
  };
}

function directionSnapshot(): DreamDirectionSnapshot {
  return {
    mode: "curated",
    granularity: "node",
    task: {
      id: "DREAM-20270101000000-abcd1234",
      title: "Synthetic dream",
      goal: "Test direction",
      direction: "forward",
      status: "running",
      current_round: 2,
      updated_at: "2027-01-01T00:00:00.000Z",
    },
    nodes: [],
    context_nodes: [],
    edges: [],
    pagination: {
      page: 1,
      page_size: 10,
      total_nodes: 0,
      total_pages: 0,
      start: 0,
      end: 0,
      has_older: false,
      has_newer: false,
    },
    summary: { node_count: 0, curated_count: 0, inferred_count: 0, by_type: {}, by_status: {} },
    curator: {
      agent_id: "agent-1",
      last_error: "",
      last_curated_at: null,
      direction_mode_started_at: null,
    },
    generated_at: "2027-01-01T00:00:00.000Z",
  };
}

function query(
  workspaceName: string | null = "dream-20270101000000-abcd1234",
): DreamEvolutionQuery {
  return {
    workspaceName,
    agentId: "agent-1",
    page: 0,
    pageSize: 20,
    includeHeartbeats: false,
  };
}

function connection(
  callTool: DreamEvolutionMcpConnection["callTool"],
): DreamEvolutionMcpConnection {
  return { callTool, close: vi.fn(async () => undefined) };
}

describe("DreamEvolutionService upstream AI70 Wave255", () => {
  it("maps a dream workspace directly to evolution and closes the MCP connection", async () => {
    expect(parseDreamTaskIdFromWorkspaceName("/repo/dream-20270101000000-abcd1234")).toBe(
      "DREAM-20270101000000-abcd1234",
    );
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const mcp = connection(async (name, args) => {
      calls.push({ name, args });
      return { structuredContent: evolutionSnapshot() };
    });
    const service = new DreamEvolutionService(async () => mcp);

    await expect(service.get(query())).resolves.toEqual(evolutionSnapshot());
    expect(calls).toEqual([
      {
        name: "dream_evolution",
        args: {
          task_id: "DREAM-20270101000000-abcd1234",
          page: 0,
          page_size: 20,
          include_heartbeats: false,
        },
      },
    ]);
    expect(mcp.close).toHaveBeenCalledTimes(1);
  });

  it("finds a task by run or judge agent identity and uses the HTTP fallback after MCP failure", async () => {
    const mcp = connection(async (name) => {
      if (name === "dream_list") {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ tasks: [{ id: "task-run", run: { agent_id: "agent-1" } }] }),
            },
          ],
        };
      }
      throw new Error("MCP unavailable");
    });
    const fallback = vi.fn(async (taskId: string) => {
      expect(taskId).toBe("task-run");
      return evolutionSnapshot("task-run");
    });
    const service = new DreamEvolutionService(async () => mcp, fallback);

    await expect(service.get(query(null))).resolves.toEqual(evolutionSnapshot("task-run"));
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(mcp.close).toHaveBeenCalledTimes(1);
  });

  it("reports both MCP and fallback failures while still releasing the connection", async () => {
    const mcpError = new Error("MCP denied");
    const fallbackError = new Error("HTTP unavailable");
    const mcp = connection(async () => {
      throw mcpError;
    });
    const service = new DreamEvolutionService(
      async () => mcp,
      async () => {
        throw fallbackError;
      },
    );

    await expect(service.get(query())).rejects.toThrow(
      "myAgents MCP 读取失败：MCP denied；myAgents HTTP 回退失败：HTTP unavailable",
    );
    expect(mcp.close).toHaveBeenCalledTimes(1);
  });

  it("returns direction and fork response formats and rejects obsolete fork inputs", async () => {
    const fork: DreamEvolutionFork = {
      source_node_id: "node-1",
      branch_id: "branch-2",
      old_agent_id: "agent-1",
      new_agent_id: "agent-2",
      agent_id: "agent-2",
      agent_reused: false,
      status: "created",
      source_progress_id: "progress-1",
    };
    const mcp = connection(async (name) => {
      if (name === "dream_direction_evolution") return { structuredContent: directionSnapshot() };
      if (name === "dream_fork") return { structuredContent: { fork } };
      return { structuredContent: [{ id: "task-judge", judge_agent_id: "agent-1" }] };
    });
    const service = new DreamEvolutionService(async () => mcp);

    await expect(
      service.getDirection({ ...query(), includeInferred: true, page: 1, pageSize: 10 }),
    ).resolves.toEqual(directionSnapshot());
    await expect(
      service.fork(query(), { direction: "continue", directionNodeId: "node-2" }),
    ).resolves.toEqual(fork);
    await expect(
      service.fork(query(), { direction: "continue", progressId: "old" }),
    ).rejects.toThrow("最新 myAgents dream_fork 已改为 directionNodeId，请更新客户端");
    expect(mcp.close).toHaveBeenCalledTimes(2);
  });
});
