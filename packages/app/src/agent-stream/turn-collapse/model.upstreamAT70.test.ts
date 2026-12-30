import { describe, expect, it } from "vitest";
import type { AgentToolCallItem, StreamItem, ThoughtItem } from "@/types/stream";
import { collapseTurns } from "./model";

const at = (seconds: number) =>
  new Date(`2026-12-30T00:00:${seconds.toString().padStart(2, "0")}.000Z`);

function user(id: string, seconds: number, turnId: string): StreamItem {
  return { kind: "user_message", id, text: id, timestamp: at(seconds), turnId };
}

function assistant(id: string, seconds: number, turnId: string, text = id): StreamItem {
  return { kind: "assistant_message", id, text, timestamp: at(seconds), turnId };
}

function thought(id: string, seconds: number, turnId: string): ThoughtItem {
  return {
    kind: "thought",
    id,
    text: "Inspecting",
    timestamp: at(seconds),
    status: "ready",
    turnId,
  };
}

function tool(id: string, seconds: number, turnId: string, name = "shell"): AgentToolCallItem {
  return {
    kind: "tool_call",
    id,
    timestamp: at(seconds),
    turnId,
    payload: {
      source: "agent",
      data: {
        provider: "codex",
        callId: id,
        name,
        status: "completed",
        error: null,
        detail:
          name === "read"
            ? { type: "read", filePath: "/repo/README.md" }
            : { type: "shell", command: "npm test", cwd: "/repo" },
      },
    },
  };
}

function collapse(
  tail: StreamItem[],
  options: Partial<{
    isLatestTurnOpen: boolean;
    expandedHostIds: ReadonlySet<string>;
    unfoldedHostIds: ReadonlySet<string>;
    previousSummaryRowsByHostId: ReadonlyMap<string, Extract<StreamItem, { kind: "turn_summary" }>>;
    getGroupedCalls: (itemId: string) => readonly (AgentToolCallItem | ThoughtItem)[] | undefined;
  }> = {},
) {
  return collapseTurns({
    tail,
    isLatestTurnOpen: options.isLatestTurnOpen ?? false,
    expandedHostIds: options.expandedHostIds ?? new Set(),
    unfoldedHostIds: options.unfoldedHostIds ?? new Set(),
    previousSummaryRowsByHostId: options.previousSummaryRowsByHostId ?? new Map(),
    getGroupedCalls: options.getGroupedCalls ?? (() => undefined),
  });
}

describe("collapseTurns upstream AT behavior", () => {
  it("folds completed work under each prompt while keeping final replies visible", () => {
    const tail = [
      user("u1", 0, "turn-1"),
      thought("thought-1", 1, "turn-1"),
      tool("tool-1", 2, "turn-1"),
      assistant("reply-1", 3, "turn-1", "first answer"),
      user("u2", 10, "turn-2"),
      tool("tool-2", 11, "turn-2", "read"),
      assistant("reply-2", 12, "turn-2", "second answer"),
    ];

    const result = collapse(tail);

    expect(result.tail.map((item) => item.kind)).toEqual([
      "user_message",
      "turn_summary",
      "assistant_message",
      "user_message",
      "turn_summary",
      "assistant_message",
    ]);
    expect(result.summaryRowsByHostId.size).toBe(2);
    expect(result.summaryRowsByHostId.get("u1")).toMatchObject({
      id: "turn-summary:u1",
      hostId: "u1",
      expanded: false,
      tools: { thoughtCount: 1, commandCount: 1 },
    });
    expect(result.summaryRowsByHostId.get("u2")).toMatchObject({
      hostId: "u2",
      tools: { readFileCount: 1 },
    });
    expect(result.hostIdByHiddenRowId.get("thought-1")).toBe("u1");
    expect(result.hostIdByHiddenRowId.get("tool-1")).toBe("u1");
    expect(result.hostIdByHiddenRowId.get("tool-2")).toBe("u2");
    expect(result.nestedItemIds.size).toBe(0);
    expect(result.liveTurn).toBeNull();
  });

  it("reveals expanded work, marks nested rows, and preserves grouped tool children", () => {
    const sourceTool = tool("tool-group", 2, "turn-1");
    const groupedChild = tool("tool-group-child", 2, "turn-1", "read");
    const tail = [
      user("u1", 0, "turn-1"),
      thought("thought-1", 1, "turn-1"),
      sourceTool,
      assistant("reply-1", 3, "turn-1"),
      user("u2", 10, "turn-2"),
      assistant("reply-2", 12, "turn-2"),
    ];

    const result = collapse(tail, {
      expandedHostIds: new Set(["u1"]),
      getGroupedCalls: (itemId) =>
        itemId === "tool-group" ? [sourceTool, groupedChild] : undefined,
    });

    expect(result.tail.map((item) => item.id)).toEqual([
      "u1",
      "turn-summary:u1",
      "thought-1",
      "tool-group",
      "tool-group-child",
      "reply-1",
      "u2",
      "reply-2",
    ]);
    expect(result.summaryRowsByHostId.get("u1")?.expanded).toBe(true);
    expect(result.nestedItemIds).toEqual(new Set(["thought-1", "tool-group", "tool-group-child"]));
    expect(result.hostIdByFoldedMessageId.get("thought-1")).toBe("u1");
    expect(result.hostIdByFoldedMessageId.get("tool-group")).toBe("u1");
    expect(result.hostIdByFoldedMessageId.get("tool-group-child")).toBe("u1");
  });

  it("leaves the latest open turn flat and reports its tool and thought ids", () => {
    const tail = [
      user("u1", 0, "turn-1"),
      thought("thought-live", 1, "turn-1"),
      tool("tool-live", 2, "turn-1"),
    ];

    const result = collapse(tail, { isLatestTurnOpen: true });

    expect(result.tail).toBe(tail);
    expect(result.summaryRowsByHostId.size).toBe(0);
    expect(result.liveTurn).toEqual({
      hostId: "u1",
      callIds: ["thought-live", "tool-live"],
    });
    expect(result.nestedItemIds.size).toBe(0);
  });

  it("keeps an explicitly unfolded closed turn unchanged", () => {
    const tail = [
      user("u1", 0, "turn-1"),
      thought("thought-1", 1, "turn-1"),
      tool("tool-1", 2, "turn-1"),
      assistant("reply-1", 3, "turn-1"),
      user("u2", 10, "turn-2"),
      assistant("reply-2", 12, "turn-2"),
    ];

    const result = collapse(tail, { unfoldedHostIds: new Set(["u1"]) });

    expect(result.tail).toBe(tail);
    expect(result.summaryRowsByHostId.has("u1")).toBe(false);
    expect(result.summaryRowsByHostId.has("u2")).toBe(false);
  });

  it("reuses an unchanged summary row and replaces it when expansion changes", () => {
    const tail = [
      user("u1", 0, "turn-1"),
      tool("tool-1", 2, "turn-1"),
      assistant("reply-1", 3, "turn-1"),
      user("u2", 10, "turn-2"),
      assistant("reply-2", 12, "turn-2"),
    ];
    const first = collapse(tail);
    const previous = first.summaryRowsByHostId;
    const repeated = collapse(tail, { previousSummaryRowsByHostId: previous });
    const expanded = collapse(tail, {
      previousSummaryRowsByHostId: previous,
      expandedHostIds: new Set(["u1"]),
    });

    expect(repeated.summaryRowsByHostId.get("u1")).toBe(previous.get("u1"));
    expect(expanded.summaryRowsByHostId.get("u1")).not.toBe(previous.get("u1"));
    expect(expanded.summaryRowsByHostId.get("u1")?.expanded).toBe(true);
  });

  it("does not fold a prompt/reply-only turn and returns stable empty projections", () => {
    const tail = [
      user("u1", 0, "turn-1"),
      assistant("reply-1", 2, "turn-1"),
      user("u2", 10, "turn-2"),
      assistant("reply-2", 12, "turn-2"),
    ];

    const result = collapse(tail);

    expect(result.tail).toBe(tail);
    expect(result.summaryRowsByHostId.size).toBe(0);
    expect(result.hostIdByFoldedMessageId.size).toBe(0);
    expect(result.hostIdByHiddenRowId.size).toBe(0);
    expect(result.nestedItemIds.size).toBe(0);
    expect(result.liveTurn).toBeNull();
  });
});
