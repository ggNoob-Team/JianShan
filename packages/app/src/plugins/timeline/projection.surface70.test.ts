import { describe, expect, it } from "vitest";
import type { StreamItem } from "@/types/stream";
import type { TimelineItemTransform } from "./model";
import { projectPluginTimelineItems } from "./projection";

const timestamp = new Date("2026-12-28T00:00:00.000Z");

function projectOne(source: StreamItem, transform: TimelineItemTransform): StreamItem[] {
  return projectPluginTimelineItems([source], transform);
}

describe("plugin timeline projection boundary flows", () => {
  it("leaves non-agent tool calls and already projected rows untouched", () => {
    let calls = 0;
    const transform: TimelineItemTransform = () => {
      calls += 1;
      return [];
    };
    const browserTool: StreamItem = {
      kind: "tool_call",
      id: "browser-1",
      timestamp,
      payload: {
        source: "orchestrator",
        data: {
          toolCallId: "call-1",
          toolName: "click",
          arguments: {},
          status: "completed",
        },
      },
    };
    const projectedRow: StreamItem = {
      kind: "plugin",
      id: "reports/report-1",
      source: {
        kind: "plugin",
        id: "source-1",
        timestamp,
        pluginId: "reports",
        pluginItemId: "source-1",
        itemKind: "report",
        version: 1,
        data: { passed: 1 },
      },
      timestamp,
      pluginId: "reports",
      pluginItemId: "report-1",
      itemKind: "report",
      version: 1,
      data: { passed: 1 },
    };

    expect(projectOne(browserTool, transform)).toEqual([browserTool]);
    expect(projectOne(projectedRow, transform)).toEqual([projectedRow]);
    expect(calls).toBe(0);
  });

  it("maps a user message into a plugin row and preserves routing metadata", () => {
    const transform: TimelineItemTransform = ({ item, phase }) => [
      {
        type: "plugin",
        id: "message",
        pluginId: "journal",
        kind: "entry",
        version: 2,
        data: { sourceType: item.type, phase },
      },
    ];
    const source: StreamItem = {
      kind: "user_message",
      id: "user-1",
      messageId: "message-1",
      timelineCursor: { epoch: "epoch-1", seq: 7, anchorSeq: 7 },
      text: "Review this",
      timestamp,
    };

    const projected = projectOne(source, transform);
    expect(projected).toHaveLength(1);
    const item = projected[0];
    if (!item || item.kind !== "plugin") throw new Error("Expected plugin projection");
    expect(item.id).toBe('["journal","user-1","message"]');
    expect(item.pluginId).toBe("journal");
    expect(item.pluginItemId).toBe("message");
    expect(item.itemKind).toBe("entry");
    expect(item.version).toBe(2);
    expect(item.data).toMatchObject({ sourceType: "user_message", phase: "complete" });
    expect(item.timelineCursor).toEqual({ epoch: "epoch-1", seq: 7, anchorSeq: 7 });
  });

  it("passes distinct source payloads for todo, compaction, and notifications", () => {
    const received: unknown[] = [];
    const transform: TimelineItemTransform = ({ item }) => {
      received.push(item);
      return undefined;
    };
    const sources: StreamItem[] = [
      {
        kind: "todo_list",
        id: "todo-1",
        timestamp,
        provider: "codex",
        items: [{ text: "Ship", completed: true }],
        activity: { type: "completed", task: "Ship" },
      },
      {
        kind: "compaction",
        id: "compact-1",
        timestamp,
        status: "completed",
        trigger: "manual",
        preTokens: 5000,
      },
      {
        kind: "notification",
        id: "error-1",
        timestamp,
        sourceType: "error",
        level: "error",
        message: "Provider failed",
      },
      {
        kind: "notification",
        id: "notice-1",
        timestamp,
        sourceType: "notification",
        level: "info",
        message: "Provider ready",
      },
    ];

    expect(projectPluginTimelineItems(sources, transform)).toEqual(sources);
    expect(received).toEqual([
      { type: "todo", items: [{ text: "Ship", completed: true }] },
      { type: "compaction", status: "completed", trigger: "manual", preTokens: 5000 },
      { type: "error", message: "Provider failed" },
      { type: "notification", level: "info", message: "Provider ready" },
    ]);
  });

  it("uses streaming phase for running tool calls and loading thoughts", () => {
    const phases: string[] = [];
    const transform: TimelineItemTransform = ({ phase }) => {
      phases.push(phase);
      return undefined;
    };
    const runningTool: StreamItem = {
      kind: "tool_call",
      id: "tool-1",
      timestamp,
      payload: {
        source: "agent",
        data: {
          provider: "codex",
          callId: "call-1",
          name: "shell",
          status: "running",
          error: null,
          detail: { type: "unknown", input: null, output: null },
        },
      },
    };
    const loadingThought: StreamItem = {
      kind: "thought",
      id: "thought-1",
      timestamp,
      text: "Thinking",
      status: "loading",
    };

    projectPluginTimelineItems([runningTool, loadingThought], transform);
    expect(phases).toEqual(["streaming", "streaming"]);
  });

  it("caches complete and streaming assistant projections independently", () => {
    const phases: string[] = [];
    const transform: TimelineItemTransform = ({ phase }) => {
      phases.push(phase);
      return undefined;
    };
    const assistant: StreamItem = {
      kind: "assistant_message",
      id: "assistant-1",
      timestamp,
      text: "Answer",
    };

    const complete = projectPluginTimelineItems([assistant], transform, "complete");
    const streaming = projectPluginTimelineItems([assistant], transform, "streaming");
    const completeAgain = projectPluginTimelineItems([assistant], transform, "complete");

    expect(complete).toEqual([assistant]);
    expect(streaming).toEqual([assistant]);
    expect(completeAgain).toEqual([assistant]);
    expect(phases).toEqual(["complete", "streaming"]);
  });
});
