import { describe, expect, it } from "vitest";
import { itemSchema } from "./wire.js";
import { appendDelta, timelineItem, todoItem, unifiedDiff } from "./timeline.js";

function item(input: Record<string, unknown>) {
  return itemSchema.parse({
    itemId: "item-1",
    revision: 1,
    kind: "agentMessage",
    status: "completed",
    ...input,
  });
}

describe("Muse timeline normalization", () => {
  it("converts Muse patches to a unified diff", () => {
    expect(
      unifiedDiff(
        JSON.stringify({
          files: [
            {
              path: "src/app.ts",
              hunks: [
                {
                  oldStart: 1,
                  oldLines: 1,
                  newStart: 1,
                  newLines: 2,
                  lines: ["-old", "+new", "+line"],
                },
              ],
            },
          ],
        }),
      ),
    ).toBe("--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,1 +1,2 @@\n-old\n+new\n+line\n");
  });

  it("maps message, reasoning, compaction, and tool states", () => {
    expect(
      timelineItem(item({ kind: "userMessage", text: "raw", displayText: "shown" }), "client-1"),
    ).toEqual({
      type: "user_message",
      id: "item-1",
      text: "shown",
      clientMessageId: "client-1",
    });
    expect(timelineItem(item({ kind: "reasoning", summary: ["first", "second"] }))).toMatchObject({
      type: "reasoning",
      text: "first\nsecond",
    });
    expect(
      timelineItem(item({ kind: "compaction", status: "inProgress", tokensBefore: 42 })),
    ).toMatchObject({
      type: "compaction",
      status: "loading",
      preTokens: 42,
    });
    expect(
      timelineItem(
        item({
          kind: "toolCall",
          tool: "shell",
          status: "inProgress",
          args: '{"command":"ls"}',
          commandText: "ls",
        }),
      ),
    ).toMatchObject({
      type: "tool_call",
      status: "running",
      detail: { type: "shell", command: "ls" },
    });
  });

  it("applies text, output, and indexed summary deltas while rejecting unknown fields", () => {
    const previous = item({
      kind: "agentMessage",
      status: "inProgress",
      text: "hello",
      visibleOutput: "out",
      summary: ["a"],
    });
    expect(
      appendDelta(previous, { itemId: "item-1", field: "text", delta: " world" }),
    ).toMatchObject({ text: "hello world" });
    expect(
      appendDelta(previous, { itemId: "item-1", field: "output", delta: "put" }),
    ).toMatchObject({ visibleOutput: "output" });
    expect(
      appendDelta(previous, { itemId: "item-1", field: "summary.2", delta: "c" }),
    ).toMatchObject({ summary: ["a", undefined, "c"] });
    expect(appendDelta(previous, { itemId: "item-1", field: "unknown", delta: "?" })).toBeNull();
  });

  it("normalizes todo status and completion fields", () => {
    expect(
      todoItem({
        viewCursor: "cursor-1",
        items: [
          { text: "pending", status: "pending" },
          { text: "active", status: "inProgress", activeForm: "Working" },
          { text: "done", status: "completed" },
        ],
      }),
    ).toEqual({
      type: "todo",
      id: "todo:cursor-1",
      items: [
        { text: "pending", completed: false, status: "pending", activeForm: undefined },
        { text: "active", completed: false, status: "in_progress", activeForm: "Working" },
        { text: "done", completed: true, status: "completed", activeForm: undefined },
      ],
    });
  });
});
