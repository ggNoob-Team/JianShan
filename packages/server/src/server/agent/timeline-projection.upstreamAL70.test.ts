import { describe, expect, test } from "vitest";

import type { AgentTimelineRow } from "./agent-timeline-store-types.js";
import { TimelineProjection } from "./timeline-projection.js";

const timestamp = (seq: number): string => new Date(1_800_000_000_000 + seq).toISOString();

function row(seq: number, item: AgentTimelineRow["item"], extras: Partial<AgentTimelineRow> = {}) {
  return { seq, timestamp: timestamp(seq), item, ...extras } satisfies AgentTimelineRow;
}

describe("TimelineProjection upstream boundaries", () => {
  test("folds a live message, reasoning, and tool lifecycle while preserving source coverage", () => {
    const projection = new TimelineProjection();

    projection.append(
      row(
        1,
        {
          type: "user_message",
          text: "Inspect the workspace",
          clientMessageId: "client-1",
        },
        { provider: "claude", turnId: "turn-1" },
      ),
    );
    projection.append(row(2, { type: "reasoning", text: "I will " }, { turnId: "turn-1" }));
    projection.append(
      row(3, { type: "reasoning", text: "inspect it first." }, { turnId: "turn-1" }),
    );
    projection.append(
      row(4, { type: "assistant_message", text: "Checking " }, { turnId: "turn-1" }),
    );
    projection.append(
      row(5, { type: "assistant_message", text: "the files." }, { turnId: "turn-1" }),
    );
    projection.append(
      row(
        6,
        {
          type: "tool_call",
          callId: "call-1",
          name: "shell",
          status: "running",
          detail: { type: "unknown", input: { command: "pwd" }, output: null },
          error: null,
          metadata: { phase: "started" },
        },
        { turnId: "turn-1" },
      ),
    );
    projection.append(
      row(7, { type: "assistant_message", text: "The workspace is ready." }, { turnId: "turn-1" }),
    );
    projection.append(
      row(
        8,
        {
          type: "tool_call",
          callId: "call-1",
          name: "shell",
          status: "completed",
          detail: { type: "shell", command: "pwd", output: "/workspace", exitCode: 0 },
          error: null,
          metadata: { phase: "finished" },
        },
        { turnId: "turn-1" },
      ),
    );

    expect(projection.getRows()).toEqual([
      expect.objectContaining({
        seq: 1,
        seqStart: 1,
        seqEnd: 1,
        item: {
          type: "user_message",
          text: "Inspect the workspace",
          clientMessageId: "client-1",
        },
      }),
      expect.objectContaining({
        seq: 3,
        seqStart: 2,
        seqEnd: 3,
        item: { type: "reasoning", text: "I will inspect it first." },
        sourceSeqRanges: [{ startSeq: 2, endSeq: 3 }],
        collapsed: ["reasoning_merge"],
      }),
      expect.objectContaining({
        seq: 5,
        seqStart: 4,
        seqEnd: 5,
        item: { type: "assistant_message", text: "Checking the files." },
        sourceSeqRanges: [{ startSeq: 4, endSeq: 5 }],
        collapsed: ["assistant_merge"],
      }),
      expect.objectContaining({
        seq: 8,
        seqStart: 6,
        seqEnd: 8,
        item: {
          type: "tool_call",
          callId: "call-1",
          name: "shell",
          status: "completed",
          detail: { type: "shell", command: "pwd", output: "/workspace", exitCode: 0 },
          error: null,
          metadata: { phase: "finished" },
        },
        sourceSeqRanges: [
          { startSeq: 6, endSeq: 6 },
          { startSeq: 8, endSeq: 8 },
        ],
        collapsed: ["tool_lifecycle"],
      }),
      expect.objectContaining({
        seq: 7,
        seqStart: 7,
        seqEnd: 7,
        item: { type: "assistant_message", text: "The workspace is ready." },
      }),
    ]);
    expect(projection.getLastItem(8)).toEqual({
      type: "tool_call",
      callId: "call-1",
      name: "shell",
      status: "completed",
      detail: { type: "shell", command: "pwd", output: "/workspace", exitCode: 0 },
      error: null,
      metadata: { phase: "finished" },
    });
  });

  test("enriches a submitted prompt and stamps metrics on its completed assistant turn", () => {
    const projection = new TimelineProjection([
      row(
        1,
        {
          type: "user_message",
          text: "Summarize the change",
          clientMessageId: "client-2",
        },
        { turnId: "turn-2" },
      ),
      row(2, { type: "assistant_message", text: "The change is complete." }, { turnId: "turn-2" }),
    ]);

    expect(
      projection.enrichSubmittedUserMessage("client-2", "provider-message-2", {
        providerPromptText: "Summarize the change [rendered]",
      }),
    ).toEqual(
      expect.objectContaining({
        item: {
          type: "user_message",
          text: "Summarize the change",
          clientMessageId: "client-2",
        },
        providerMessageId: "provider-message-2",
        providerPromptText: "Summarize the change [rendered]",
      }),
    );
    expect(projection.enrichSubmittedUserMessage("missing", "provider-message-missing")).toBeNull();

    expect(
      projection.stampTurnMetrics([{ label: "Tokens", value: "42", tone: "ok" }], "turn-2"),
    ).toEqual(
      expect.objectContaining({
        item: { type: "assistant_message", text: "The change is complete." },
        turnMetrics: [{ label: "Tokens", value: "42", tone: "ok" }],
      }),
    );
    expect(projection.getLastAssistantMessage("turn-2")).toBe("The change is complete.");
  });

  test("retires late output but clears retired identities when a provider session recovers", () => {
    const projection = new TimelineProjection([
      row(1, { type: "user_message", text: "Run the command" }, { turnId: "old-turn" }),
      row(
        2,
        {
          type: "tool_call",
          callId: "reused-call",
          name: "shell",
          status: "running",
          detail: { type: "unknown", input: { command: "make" }, output: null },
          error: null,
        },
        { turnId: "old-turn" },
      ),
      row(
        3,
        { type: "assistant_message", text: "Waiting for the command." },
        { turnId: "old-turn" },
      ),
    ]);

    expect(projection.retire({ seq: 4, retireFromSeq: 2 }).map((entry) => entry.item.type)).toEqual(
      ["tool_call", "assistant_message"],
    );
    expect(
      projection.isRetired({
        turnId: "old-turn",
        item: {
          type: "tool_call",
          callId: "reused-call",
          name: "shell",
          status: "completed",
          detail: { type: "plain_text", text: "late" },
          error: null,
        },
      }),
    ).toBe(true);

    projection.append(
      row(5, {
        type: "provider_switch",
        fromProvider: "claude",
        toProvider: "codex",
        context: { includedItems: 1, truncated: false, charCount: 10, budgetChars: 100 },
      }),
    );
    expect(projection.getActiveSegmentStartSeq()).toBe(5);
    expect(
      projection.isRetired({
        turnId: "new-turn",
        item: {
          type: "tool_call",
          callId: "reused-call",
          name: "shell",
          status: "running",
          detail: { type: "unknown", input: { command: "make" }, output: null },
          error: null,
        },
      }),
    ).toBe(false);

    projection.append(
      row(
        6,
        {
          type: "tool_call",
          callId: "reused-call",
          name: "shell",
          status: "running",
          detail: { type: "unknown", input: { command: "make" }, output: null },
          error: null,
        },
        { turnId: "new-turn" },
      ),
    );
    expect(projection.getRows().at(-1)?.item).toEqual({
      type: "tool_call",
      callId: "reused-call",
      name: "shell",
      status: "running",
      detail: { type: "unknown", input: { command: "make" }, output: null },
      error: null,
    });
  });

  test("advances an after page through retired source coverage and reports the retirement", () => {
    const projection = new TimelineProjection([
      row(1, { type: "user_message", text: "Old prompt" }),
      row(2, { type: "assistant_message", text: "Old answer" }),
    ]);
    projection.retire({ seq: 3, retireFromSeq: 1 });
    projection.append(row(4, { type: "user_message", text: "New prompt" }));
    projection.append(row(5, { type: "assistant_message", text: "New answer" }));

    expect(
      projection.selectPage({
        direction: "after",
        bounds: { minSeq: 1, maxSeq: 5 },
        cursorSeq: 0,
        limit: 10,
      }),
    ).toEqual({
      entries: [
        expect.objectContaining({
          item: { type: "user_message", text: "New prompt" },
          seqStart: 4,
          seqEnd: 4,
        }),
        expect.objectContaining({
          item: { type: "assistant_message", text: "New answer" },
          seqStart: 5,
          seqEnd: 5,
        }),
      ],
      startSeq: 1,
      endSeq: 5,
      hasOlder: false,
      hasNewer: false,
      retirements: [{ seq: 3, retireFromSeq: 1 }],
    });
  });
});
