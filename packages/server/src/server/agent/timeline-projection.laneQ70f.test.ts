import { describe, expect, test } from "vitest";

import type { AgentTimelineRow } from "./agent-manager.js";
import {
  findProjectedTimelineEntryForCursor,
  projectTimelineRows,
  selectItemsByProjectedLimit,
  type TimelineProjectionEntry,
} from "./timeline-projection.js";

function row(seq: number, item: AgentTimelineRow["item"]): AgentTimelineRow {
  return {
    seq,
    timestamp: new Date(1_700_000_000_000 + seq).toISOString(),
    item,
  };
}

function toolEntry(
  seqStart: number,
  seqEnd: number,
  callId: string,
  name: string,
): TimelineProjectionEntry {
  return {
    item: {
      type: "tool_call",
      callId,
      name,
      status: "completed",
      detail: { type: "plain_text", text: "done" },
      error: null,
    },
    timestamp: new Date(1_700_000_000_000 + seqEnd).toISOString(),
    seqStart,
    seqEnd,
    sourceSeqRanges: [{ startSeq: seqStart, endSeq: seqEnd }],
    collapsed: ["tool_lifecycle"],
  };
}

describe("timeline projection lane boundaries", () => {
  test("collapses a tool lifecycle with a richer later detail while preserving metadata", () => {
    const projected = projectTimelineRows({
      mode: "projected",
      rows: [
        row(1, {
          type: "tool_call",
          callId: "call-1",
          name: "shell",
          status: "running",
          detail: { type: "unknown", input: { command: "pwd" }, output: null },
          error: null,
          metadata: { phase: "start" },
        }),
        row(2, { type: "assistant_message", text: "working" }),
        row(3, {
          type: "tool_call",
          callId: "call-1",
          name: "shell",
          status: "failed",
          detail: { type: "shell", command: "pwd", output: "/tmp", exitCode: 1 },
          error: "permission denied",
          metadata: { phase: "end" },
        }),
      ],
    });

    expect(projected[0]).toMatchObject({
      item: {
        type: "tool_call",
        callId: "call-1",
        status: "failed",
        error: "permission denied",
        detail: { type: "shell", command: "pwd", output: "/tmp", exitCode: 1 },
        metadata: { phase: "end" },
      },
      seqStart: 1,
      seqEnd: 3,
      sourceSeqRanges: [
        { startSeq: 1, endSeq: 1 },
        { startSeq: 3, endSeq: 3 },
      ],
      collapsed: ["tool_lifecycle"],
    });
    expect(projected[1]?.item).toEqual({ type: "assistant_message", text: "working" });
  });

  test("returns an empty page with directional boundaries for empty history", () => {
    expect(
      selectItemsByProjectedLimit({
        items: [],
        direction: "after",
        limit: 10,
      }),
    ).toEqual({ items: [], totalProjected: 0, shownProjected: 0 });
  });

  test("uses exact and tool identity to disambiguate overlapping cursor ownership", () => {
    const first = toolEntry(1, 5, "call-1", "shell");
    const second = toolEntry(3, 5, "call-2", "read");

    expect(findProjectedTimelineEntryForCursor([first, second], 5)).toBeNull();
    expect(
      findProjectedTimelineEntryForCursor([first, second], 5, { callId: "call-1", name: "shell" }),
    ).toBe(first);
    expect(
      findProjectedTimelineEntryForCursor([first, second], 4, { callId: "call-2", name: "read" }),
    ).toBe(second);
    expect(findProjectedTimelineEntryForCursor([first], 99)).toBeNull();
  });

  test("selects projected flat items from the tail and preserves canonical source order", () => {
    expect(
      selectItemsByProjectedLimit({
        items: [
          { type: "assistant_message", text: "a" },
          { type: "assistant_message", text: "b" },
          { type: "user_message", text: "next" },
        ],
        direction: "tail",
        limit: 2,
      }),
    ).toEqual({
      items: [
        { type: "assistant_message", text: "a" },
        { type: "assistant_message", text: "b" },
        { type: "user_message", text: "next" },
      ],
      totalProjected: 2,
      shownProjected: 2,
    });
  });
});
