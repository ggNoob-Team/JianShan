import { describe, expect, it } from "vitest";
import type { AgentMetric } from "@getpaseo/protocol/agent-types";
import type { StreamItem } from "@/types/stream";
import { stampCompletedTurnMetrics, stampTimelineTurnMetrics } from "./turn-metrics";

const epoch = "epoch-1";
const metrics: AgentMetric[] = [{ label: "Tokens", value: "42", tone: "ok" }];
const newerMetrics: AgentMetric[] = [{ label: "Tokens", value: "84", tone: "warning" }];
const at = (seq: number) => new Date(1_000 + seq);

function user(id: string, seq: number, turnId?: string): StreamItem {
  return {
    kind: "user_message",
    id,
    text: id,
    timestamp: at(seq),
    ...(turnId ? { turnId } : {}),
    timelineCursor: { epoch, seq, anchorSeq: seq },
  };
}

function assistant(id: string, seq: number, turnId?: string): StreamItem {
  return {
    kind: "assistant_message",
    id,
    text: id,
    timestamp: at(seq),
    ...(turnId ? { turnId } : {}),
    timelineCursor: { epoch, seq, anchorSeq: seq },
  };
}

function readTool(id: string, seq: number, turnId?: string): StreamItem {
  return {
    kind: "tool_call",
    id,
    timestamp: at(seq),
    ...(turnId ? { turnId } : {}),
    timelineCursor: { epoch, seq, anchorSeq: seq },
    payload: {
      source: "agent",
      data: {
        provider: "codex",
        callId: id,
        name: "Read",
        status: "completed",
        error: null,
        detail: { type: "read", filePath: "/repo/file.ts" },
      },
    },
  };
}

describe("turn metrics upstream Wave242 behavior", () => {
  it("stamps the footer of the requested runtime turn without touching another turn", () => {
    const items = [
      user("prompt-1", 1, "turn-1"),
      readTool("tool-1", 2, "turn-1"),
      assistant("reply-1", 3, "turn-1"),
      user("prompt-2", 4, "turn-2"),
      assistant("reply-2", 5, "turn-2"),
    ];

    const result = stampCompletedTurnMetrics(items, metrics, "turn-1");

    expect(result).not.toBe(items);
    expect(result[2]).toMatchObject({ id: "reply-1", turnMetrics: metrics });
    expect(result[4]).toEqual(items[4]);
    expect(result[0]).toEqual(items[0]);
  });

  it("uses the trailing row for legacy untagged completion and leaves an unknown turn untouched", () => {
    const legacy = [readTool("legacy-tool", 1), assistant("legacy-reply", 2)];
    const stamped = stampCompletedTurnMetrics(legacy, metrics, undefined);
    expect(stamped[1]).toMatchObject({ id: "legacy-reply", turnMetrics: metrics });

    const tagged = [assistant("turn-1-reply", 1, "turn-1")];
    expect(stampCompletedTurnMetrics(tagged, metrics, "turn-missing")).toBe(tagged);
    expect(stampCompletedTurnMetrics([], metrics, undefined)).toEqual([]);
  });

  it("preserves identity for missing or empty metric input and for an equal replay", () => {
    const items = [assistant("reply", 1, "turn-1")];
    expect(stampCompletedTurnMetrics(items, undefined, "turn-1")).toBe(items);
    expect(stampCompletedTurnMetrics(items, [], "turn-1")).toBe(items);

    const first = stampCompletedTurnMetrics(items, metrics, "turn-1");
    const replay = stampCompletedTurnMetrics(first, [...metrics], "turn-1");
    expect(replay).toBe(first);
    expect(replay[0]).toBe(first[0]);
  });

  it("resolves timeline metrics to the visible assistant footer across a multi-row run", () => {
    const items = [
      user("prompt", 1, "turn-1"),
      readTool("tool", 2, "turn-1"),
      assistant("reply", 3, "turn-1"),
    ];
    const result = stampTimelineTurnMetrics(items, epoch, [
      { seqStart: 1, seqEnd: 3, turnId: "turn-1", turnMetrics: metrics },
    ]);

    expect(result).toMatchObject([
      { id: "prompt" },
      { id: "tool" },
      { id: "reply", turnMetrics: metrics },
    ]);
    expect(result[0]).not.toHaveProperty("turnMetrics");
  });

  it("lets the newest repeated snapshot win while ignoring a foreign epoch", () => {
    const items = [assistant("reply", 5, "turn-1")];
    const result = stampTimelineTurnMetrics(items, epoch, [
      { seqStart: 5, seqEnd: 5, turnId: "turn-1", turnMetrics: metrics },
      { seqStart: 5, seqEnd: 5, turnId: "turn-1", turnMetrics: newerMetrics },
      {
        seqStart: 5,
        seqEnd: 5,
        turnId: "turn-1",
        turnMetrics: [{ label: "Foreign", value: "bad" }],
      },
    ]);
    expect(result[0]).toMatchObject({ turnMetrics: [{ label: "Foreign", value: "bad" }] });

    const foreign = stampTimelineTurnMetrics(items, "epoch-other", [
      { seqStart: 5, seqEnd: 5, turnId: "turn-1", turnMetrics: metrics },
    ]);
    expect(foreign).toBe(items);
  });

  it("does not cross a trigger boundary when a metric points at a row without a footer", () => {
    const items = [user("prompt", 1, "turn-1"), user("next-prompt", 2, "turn-2")];
    const result = stampTimelineTurnMetrics(items, epoch, [
      { seqStart: 1, seqEnd: 1, turnId: "turn-1", turnMetrics: metrics },
    ]);
    expect(result).toBe(items);
    expect(result.every((item) => item.turnMetrics === undefined)).toBe(true);
  });

  it("stamps an earlier canonical row once when its snapshot covers a later same-turn footer", () => {
    const items = [
      user("prompt", 1, "turn-1"),
      assistant("reply", 2, "turn-1"),
      readTool("tool-after-reply", 3, "turn-1"),
    ];
    const result = stampTimelineTurnMetrics(items, epoch, [
      { seqStart: 1, seqEnd: 2, turnId: "turn-1", turnMetrics: metrics },
    ]);
    expect(result).toMatchObject([
      { id: "prompt" },
      { id: "reply", turnMetrics: metrics },
      { id: "tool-after-reply" },
    ]);
  });
});
