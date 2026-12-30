import { describe, expect, it, vi } from "vitest";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import {
  AgentTimelineItemDetailCache,
  loadToolCallDetail,
  toolCallDetailCacheKey,
  type ToolCallDetailLoaderInput,
} from "./agent-timeline-item-detail";

function toolEntry(overrides: Record<string, unknown> = {}): AgentTimelineItem {
  return {
    type: "tool_call",
    callId: "call-1",
    name: "exec_command",
    detail: { type: "shell", command: "printf ready", output: "ready" },
    error: null,
    ...overrides,
  } as AgentTimelineItem;
}

const baseInput: Omit<ToolCallDetailLoaderInput, "fetchDetail"> = {
  serverId: "host-1",
  agentId: "agent-1",
  cursor: { epoch: "epoch-1", seq: 42 },
  callId: "call-1",
  name: "exec_command",
};

describe("merged timeline detail loading boundaries", () => {
  it("returns metadata and agent message fields from a matching detail response", async () => {
    const result = await loadToolCallDetail({
      ...baseInput,
      cache: new AgentTimelineItemDetailCache(),
      fetchDetail: async () => ({
        entry: {
          item: toolEntry({
            metadata: { exitCode: 0, source: "history" },
            agentMessage: { role: "assistant", content: [{ type: "text", text: "done" }] },
          }),
        },
        staleCursor: false,
        error: null,
      }),
    });

    expect(result.detail).toEqual({ type: "shell", command: "printf ready", output: "ready" });
    expect(result.error).toBeNull();
    expect(result.metadata).toEqual({ exitCode: 0, source: "history" });
    expect(result.agentMessage).toEqual({
      role: "assistant",
      content: [{ type: "text", text: "done" }],
    });
  });

  it("clears a failed in-flight request so the same identity can recover", async () => {
    const cache = new AgentTimelineItemDetailCache();
    let calls = 0;
    const fetchDetail = async () => {
      calls += 1;
      if (calls === 1) return { entry: null, staleCursor: false, error: "temporary failure" };
      return { entry: { item: toolEntry() }, staleCursor: false, error: null };
    };

    await expect(loadToolCallDetail({ ...baseInput, cache, fetchDetail })).rejects.toThrow(
      "temporary failure",
    );
    const recovered = await loadToolCallDetail({ ...baseInput, cache, fetchDetail });

    expect(recovered.detail).toEqual({ type: "shell", command: "printf ready", output: "ready" });
    expect(calls).toBe(2);
    expect(cache.size).toBe(1);
  });

  it("preserves recency when a cached detail is read before eviction", async () => {
    const cache = new AgentTimelineItemDetailCache({ maxEntries: 2, maxBytes: 10_000 });
    const load = (callId: string) =>
      loadToolCallDetail({
        ...baseInput,
        callId,
        cache,
        fetchDetail: async () => ({
          entry: { item: toolEntry({ callId }) },
          staleCursor: false,
          error: null,
        }),
      });

    const first = await load("first");
    await load("second");
    expect(cache.get(toolCallDetailCacheKey({ ...baseInput, callId: "first" }))).toBe(first);
    await load("third");

    expect(cache.get(toolCallDetailCacheKey({ ...baseInput, callId: "first" }))).toBe(first);
    expect(cache.get(toolCallDetailCacheKey({ ...baseInput, callId: "second" }))).toBeUndefined();
  });

  it("does not retain oversized details but still returns the complete response", async () => {
    const cache = new AgentTimelineItemDetailCache({ maxEntries: 4, maxBytes: 32 });
    const detail = { type: "plain_text" as const, text: "x".repeat(200) };
    const result = await loadToolCallDetail({
      ...baseInput,
      cache,
      fetchDetail: async () => ({
        entry: { item: toolEntry({ detail }) },
        staleCursor: false,
        error: null,
      }),
    });

    expect(result.detail).toEqual(detail);
    expect(cache.size).toBe(0);
    expect(cache.bytes).toBe(0);
  });

  it("rejects a changed tool name without poisoning the cache identity", async () => {
    const cache = new AgentTimelineItemDetailCache();
    const fetchDetail = vi.fn(async () => ({
      entry: { item: toolEntry({ name: "different_tool" }) },
      staleCursor: false,
      error: null,
    }));

    await expect(loadToolCallDetail({ ...baseInput, cache, fetchDetail })).rejects.toThrow(
      "Timeline item detail no longer matches this tool call.",
    );
    expect(cache.size).toBe(0);
    expect(fetchDetail).toHaveBeenCalledTimes(1);
  });
});
