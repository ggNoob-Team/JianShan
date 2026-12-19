import { describe, expect, it } from "vitest";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import {
  AgentTimelineItemDetailCache,
  loadToolCallDetail,
  toolCallDetailCacheKey,
  type ToolCallDetailResolution,
} from "./agent-timeline-item-detail";

const baseInput = {
  serverId: "srv-1",
  agentId: "agent-1",
  cursor: { epoch: "epoch-1", seq: 42 },
  callId: "call-1",
  name: "bash",
};

function toolEntry(overrides?: {
  callId?: string;
  name?: string;
}): Extract<AgentTimelineItem, { type: "tool_call" }> {
  return {
    type: "tool_call",
    callId: overrides?.callId ?? "call-1",
    name: overrides?.name ?? "bash",
    status: "completed",
    error: null,
    detail: { type: "shell", command: "cat huge.log", output: "full output", exitCode: 0 },
  };
}

function resolution(output = "full output"): ToolCallDetailResolution {
  return {
    detail: { type: "shell", command: "cat huge.log", output, exitCode: 0 },
    error: null,
  };
}

describe("loadToolCallDetail", () => {
  it("returns the full tool payload for a matching projected item", async () => {
    let calls = 0;
    const result = await loadToolCallDetail({
      ...baseInput,
      cache: new AgentTimelineItemDetailCache(),
      fetchDetail: async (agentId, cursor) => {
        calls += 1;
        expect(agentId).toBe("agent-1");
        expect(cursor).toEqual({ epoch: "epoch-1", seq: 42 });
        return {
          entry: {
            item: toolEntry(),
          } as never,
          staleCursor: false,
          error: null,
        };
      },
    });

    expect(calls).toBe(1);
    expect(result).toEqual({
      detail: { type: "shell", command: "cat huge.log", output: "full output", exitCode: 0 },
      error: null,
    });
  });

  it("deduplicates concurrent loads and serves later expansions from the LRU", async () => {
    const cache = new AgentTimelineItemDetailCache({ maxEntries: 4, maxBytes: 4_096 });
    let calls = 0;
    let resolveFetch: (() => void) | undefined;
    const fetchDetail = async () => {
      calls += 1;
      await new Promise<void>((resolve) => {
        resolveFetch = resolve;
      });
      return {
        entry: { item: toolEntry() } as never,
        staleCursor: false,
        error: null,
      };
    };

    const first = loadToolCallDetail({ ...baseInput, cache, fetchDetail });
    const second = loadToolCallDetail({ ...baseInput, cache, fetchDetail });
    await Promise.resolve();
    expect(calls).toBe(1);
    resolveFetch?.();
    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(secondResult).toBe(firstResult);

    const third = await loadToolCallDetail({ ...baseInput, cache, fetchDetail });
    expect(third).toBe(firstResult);
    expect(calls).toBe(1);
  });

  it("rejects stale, mismatched, and unsupported detail responses", async () => {
    const cases: Array<{
      response: {
        entry: { item: AgentTimelineItem } | null;
        staleCursor: boolean;
        error: string | null;
      };
      message: string;
    }> = [
      {
        response: { entry: { item: toolEntry() }, staleCursor: true, error: null },
        message: "Timeline item changed; reload history and try again.",
      },
      {
        response: { entry: { item: toolEntry() }, staleCursor: false, error: "agent unavailable" },
        message: "agent unavailable",
      },
      {
        response: { entry: null, staleCursor: false, error: null },
        message: "Timeline item detail is unavailable.",
      },
      {
        response: {
          entry: { item: toolEntry({ callId: "other-call" }) },
          staleCursor: false,
          error: null,
        },
        message: "Timeline item detail no longer matches this tool call.",
      },
      {
        response: {
          entry: { item: { type: "assistant_message", text: "not a tool" } },
          staleCursor: false,
          error: null,
        },
        message: "Timeline item detail is unavailable.",
      },
    ];

    for (const testCase of cases) {
      await expect(
        loadToolCallDetail({
          ...baseInput,
          cache: new AgentTimelineItemDetailCache(),
          fetchDetail: async () => testCase.response,
        }),
      ).rejects.toThrow(testCase.message);
    }
  });
});

describe("AgentTimelineItemDetailCache", () => {
  it("evicts the least recently used entry when the entry limit is exceeded", async () => {
    const cache = new AgentTimelineItemDetailCache({ maxEntries: 2, maxBytes: 4_096 });
    await cache.load("a", async () => resolution("a"));
    await cache.load("b", async () => resolution("b"));
    expect(cache.get("a")).toEqual(resolution("a"));
    await cache.load("c", async () => resolution("c"));

    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBeDefined();
    expect(cache.get("c")).toBeDefined();
    expect(cache.size).toBe(2);
  });

  it("returns oversized details without retaining them", async () => {
    const cache = new AgentTimelineItemDetailCache({ maxEntries: 10, maxBytes: 64 });
    let calls = 0;
    const fetchDetail = async () => {
      calls += 1;
      return { entry: { item: toolEntry() } as never, staleCursor: false, error: null };
    };

    await loadToolCallDetail({ ...baseInput, cache, fetchDetail });
    await loadToolCallDetail({ ...baseInput, cache, fetchDetail });

    expect(calls).toBe(2);
    expect(cache.size).toBe(0);
  });

  it("keys caches by host, agent, epoch, cursor, and tool identity", () => {
    const a = toolCallDetailCacheKey(baseInput);
    expect(a).not.toBe(toolCallDetailCacheKey({ ...baseInput, serverId: "srv-2" }));
    expect(a).not.toBe(toolCallDetailCacheKey({ ...baseInput, agentId: "agent-2" }));
    expect(a).not.toBe(
      toolCallDetailCacheKey({ ...baseInput, cursor: { epoch: "epoch-1", seq: 43 } }),
    );
    expect(a).not.toBe(
      toolCallDetailCacheKey({ ...baseInput, cursor: { epoch: "epoch-2", seq: 42 } }),
    );
    expect(a).not.toBe(toolCallDetailCacheKey({ ...baseInput, callId: "call-2" }));
  });
});
