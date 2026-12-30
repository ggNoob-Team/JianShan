import { describe, expect, test } from "vitest";

import type { AgentTimelineRow } from "./agent-timeline-store-types.js";
import {
  TimelineProjection,
  coalesceTimelineRetirements,
  foldTimelineRow,
  mergeToolCallItems,
} from "./timeline-projection.js";

function row(
  seq: number,
  item: AgentTimelineRow["item"],
  extras: Partial<AgentTimelineRow> = {},
): AgentTimelineRow {
  return {
    seq,
    timestamp: new Date(1_800_000_000_000 + seq).toISOString(),
    item,
    ...extras,
  };
}

function tool<Status extends "running" | "completed" | "failed">(
  callId: string,
  status: Status,
  label: string,
) {
  return {
    type: "tool_call" as const,
    callId,
    name: "shell",
    status,
    detail: { type: "plain_text" as const, label },
    error: null,
    metadata: { label },
  };
}

describe("TimelineProjection recovery and page boundaries", () => {
  test("merges assistant chunks across notices and preserves the final turn metadata", () => {
    const projection = new TimelineProjection();
    projection.append(
      row(1, { type: "assistant_message", text: "first ", messageId: "m" }, { turnId: "t" }),
    );
    projection.append(row(2, { type: "notification", level: "info", message: "notice" }));
    projection.append(
      row(
        3,
        { type: "assistant_message", text: "second", messageId: "m" },
        {
          turnId: "t",
          providerMessageId: "provider-m",
          turnMetrics: [{ label: "tokens", value: "2" }],
        },
      ),
    );

    const rows = projection.getRows();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      item: { type: "assistant_message", text: "first second", messageId: "m" },
      seqStart: 1,
      seqEnd: 3,
      collapsed: ["assistant_merge"],
      turnMetrics: [{ label: "tokens", value: "2" }],
    });
    expect(projection.getLastAssistantMessage()).toBe("first second");
  });

  test("folds tool lifecycle metadata, failure errors, and identity updates atomically", () => {
    const initial = row(1, tool("call", "running", "start"));
    const completed = row(2, {
      ...tool("call", "completed", "done"),
      detail: { type: "shell", command: "pwd", output: "/tmp", exitCode: 0 },
      error: null,
      metadata: { result: "ok" },
    });
    const folded = foldTimelineRow({ row: completed, identityRow: undefined, lastRow: undefined });
    expect(folded.kind).toBe("new");
    const lifecycle = new TimelineProjection([initial]);
    lifecycle.append(completed);
    expect(lifecycle.getRows()[0]).toMatchObject({
      item: {
        type: "tool_call",
        status: "completed",
        detail: { type: "shell", command: "pwd", output: "/tmp", exitCode: 0 },
        metadata: { label: "start", result: "ok" },
      },
      seqStart: 1,
      seqEnd: 2,
      collapsed: ["tool_lifecycle"],
    });
    expect(
      mergeToolCallItems(tool("call", "running", "old"), {
        ...tool("call", "failed", "failed"),
        error: "boom",
      }).error,
    ).toBe("boom");
  });

  test("selects whole-turn windows and coalesces adjacent retirements only across uncovered ranges", () => {
    const projection = new TimelineProjection([
      row(1, { type: "user_message", text: "one" }, { turnId: "t1" }),
      row(2, { type: "assistant_message", text: "answer" }, { turnId: "t1" }),
      row(3, { type: "user_message", text: "two" }, { turnId: "t2" }),
      row(4, { type: "assistant_message", text: "answer two" }, { turnId: "t2" }),
      row(5, { type: "user_message", text: "three" }, { turnId: "t3" }),
    ]);
    const page = projection.selectPage({
      direction: "before",
      bounds: { minSeq: 1, maxSeq: 5 },
      cursorSeq: 5,
      limit: 1,
      wholeTurns: true,
    });
    expect(page.entries.map((entry) => entry.item)).toEqual([
      { type: "user_message", text: "two" },
      { type: "assistant_message", text: "answer two" },
    ]);
    expect(page.hasOlder).toBe(true);
    expect(page.hasNewer).toBe(true);

    expect(
      coalesceTimelineRetirements(
        [
          { seq: 6, retireFromSeq: 1 },
          { seq: 7, retireFromSeq: 3 },
          { seq: 8, retireFromSeq: 5 },
        ],
        (start, end) => start === 7 && end === 5,
      ),
    ).toEqual([
      { seq: 7, retireFromSeq: 1 },
      { seq: 8, retireFromSeq: 5 },
    ]);
  });
});
