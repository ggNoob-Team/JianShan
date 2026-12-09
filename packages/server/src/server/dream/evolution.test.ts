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
  it("restarts a direction through the latest dream_fork contract", async () => {
    const mcpFork = {
      task: snapshot.task,
      fork: {
        source_node_id: "direction-1",
        branch_id: "DREAM-20261201000000-abcdef12:branch-2",
        agent_id: "agent-run",
        agent_reused: true,
        status: "running",
      },
    };
    const callTool = vi.fn(async () => textResult(mcpFork));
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
        {
          direction: "Restart from the checkpoint.",
          directionNodeId: "direction-1",
        },
      ),
    ).resolves.toMatchObject({
      source_node_id: "direction-1",
      old_agent_id: "agent-run",
      new_agent_id: "agent-run",
      agent_id: "agent-run",
      agent_reused: true,
      status: "running",
    });

    expect(callTool).toHaveBeenCalledWith("dream_fork", {
      task_id: "DREAM-20261201000000-abcdef12",
      direction_node_id: "direction-1",
      direction: "Restart from the checkpoint.",
    });
    expect(close).toHaveBeenCalledOnce();
  });

  it("rejects legacy progress and node fork inputs against the latest MCP", async () => {
    const callTool = vi.fn(async () => textResult({}));
    const service = new DreamEvolutionService(async () => ({
      callTool,
      close: async () => undefined,
    }));
    const query = {
      workspaceName: "dream/dream-20261201000000-abcdef12",
      agentId: "agent-run",
      page: 0,
      pageSize: 50,
      includeHeartbeats: false,
    };

    await expect(
      service.fork(query, { direction: "Keep the graph readable.", progressId: "progress-1" }),
    ).rejects.toThrow("directionNodeId");
    await expect(service.fork(query, { nodeId: "node-1" })).rejects.toThrow("directionNodeId");
    expect(callTool).not.toHaveBeenCalled();
  });

  it("reads direction nodes without legacy fork metadata enrichment", async () => {
    const directionNode = {
      node_id: "direction-1",
      parent_node_id: "",
      branch_id: "branch-1",
      semantic_type: "goal",
      type_label: "Goal",
      title: "Direction 1",
      statement: "Keep the graph readable.",
      rationale: "Initial direction",
      status: "active",
      confidence: 0.85,
      session_refs: ["run-1"],
      source_record_ids: ["record-1", "record-2", "origin-progress"],
      evidence: ["evidence"],
      next_action: "Continue",
      source: "inferred",
      node_unit: "direction_branch",
      direction: "Keep the graph readable.",
      direction_source: "system",
      first_round: 1,
      last_round: 1,
      round_count: 1,
      run_count: 1,
      evidence_count: 1,
      last_decision: "continue",
      fork_origin_node_id: "old-node",
      fork_origin_progress_id: "origin-progress",
      progress_nodes: [
        {
          record_id: "record-1",
          round_id: "round-1",
          round: 1,
          phase: "judged",
          source: "judge",
          summary: "The round made progress.",
          direction: "Keep the graph readable.",
          goal_gap: "One step remains.",
          progress: "improved",
          decision: "continue",
          evidence: ["A test passed."],
          next_action: "Run the next round.",
          blocked_reason: "",
          run_id: "run-1",
          occurred_at: "2026-12-01T08:00:00.000000+00:00",
          direction_node_id: "direction-1",
          forkable: false,
          fork_error: "该进展没有可用的分叉锚点",
        },
        {
          record_id: "record-2",
          round_id: "round-2",
          round: 2,
          phase: "judged",
          source: "judge",
          summary: "The latest round made progress.",
          direction: "Keep the graph readable.",
          goal_gap: "One step remains.",
          progress: "improved",
          decision: "continue",
          evidence: ["A test passed."],
          next_action: "Run the next round.",
          blocked_reason: "",
          run_id: "run-2",
          occurred_at: "2026-12-01T08:01:00.000000+00:00",
          direction_node_id: "direction-1",
          forkable: true,
          fork_error: "",
        },
      ],
      events: [],
      revision: 1,
      created_at: "2026-12-01T08:00:00.000000+00:00",
      updated_at: "2026-12-01T08:00:00.000000+00:00",
    };
    const directionWithoutProgress = {
      ...directionNode,
      node_id: "direction-2",
      title: "Direction 2",
      source_record_ids: ["record-1"],
      progress_nodes: [],
    };
    const directionSnapshot = {
      mode: "semantic",
      granularity: "direction_branch",
      task: snapshot.task,
      nodes: [directionNode, directionWithoutProgress],
      context_nodes: [],
      edges: [],
      pagination: {
        page: 0,
        page_size: 20,
        total_nodes: 2,
        total_pages: 1,
        start: 0,
        end: 2,
        has_older: false,
        has_newer: false,
      },
      summary: {
        node_count: 2,
        curated_count: 0,
        inferred_count: 1,
        by_type: { goal: 1 },
        by_status: { active: 1 },
      },
      curator: {
        agent_id: "",
        last_error: "",
        last_curated_at: null,
        direction_mode_started_at: "2026-12-01T08:00:00.000000+00:00",
      },
      generated_at: "2026-12-01T08:00:01.000000+00:00",
    };
    const oldNode = {
      node_id: "round-1",
      parent_node_id: "",
      branch_id: "branch-1",
      round: 1,
      phase: "judged",
      source: "judge",
      summary: "The round made progress.",
      direction: "Keep the graph readable.",
      goal_gap: "One step remains.",
      direction_aligned: true,
      progress: "improved",
      decision: "continue",
      evidence: ["A test passed."],
      next_action: "Run the next round.",
      blocked_reason: "",
      from_status: "judging",
      to_status: "ready",
      run_id: "run-1",
      occurred_at: "2026-12-01T08:00:00.000000+00:00",
      events: [
        {
          record_id: "record-1",
          phase: "judged",
          source: "judge",
          summary: "The round made progress.",
          decision: "continue",
          evidence: ["A test passed."],
          next_action: "Run the next round.",
          blocked_reason: "",
          occurred_at: "2026-12-01T08:00:00.000000+00:00",
        },
      ],
      forkable: true,
      fork_anchor_status: "available",
      fork_error: "",
    };
    const originNode = {
      ...oldNode,
      node_id: "origin-round",
      events: [{ ...oldNode.events[0], record_id: "origin-progress" }],
    };
    const oldSnapshot = {
      ...snapshot,
      nodes: [oldNode, originNode],
      pagination: { ...snapshot.pagination, total_nodes: 2, total_pages: 1, end: 2 },
    };
    const callTool = vi.fn(async (name: string) =>
      textResult(name === "dream_direction_evolution" ? directionSnapshot : oldSnapshot),
    );
    const service = new DreamEvolutionService(async () => ({
      callTool,
      close: async () => undefined,
    }));

    const result = await service.getDirection({
      workspaceName: "dream/dream-20261201000000-abcdef12",
      agentId: "agent-run",
      page: 0,
      pageSize: 20,
      includeInferred: true,
    });

    expect(callTool).toHaveBeenCalledWith("dream_direction_evolution", {
      task_id: "DREAM-20261201000000-abcdef12",
      page: 0,
      page_size: 20,
      include_inferred: true,
    });
    expect(callTool).toHaveBeenCalledOnce();
    expect(result.nodes[0]).toMatchObject({ node_id: "direction-1", status: "active" });
    expect(result.nodes[1]).toMatchObject({ node_id: "direction-2", status: "active" });
    expect(result.nodes[0]?.forkable).toBeUndefined();
    expect(result.nodes[1]?.forkable).toBeUndefined();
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
