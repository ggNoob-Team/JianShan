import { describe, expect, it } from "vitest";
import type { ToolCallDetail } from "@getpaseo/protocol/agent-types";
import type { StreamItem, ToolCallItem } from "@/types/stream";
import {
  describeToolCall,
  groupLiveToolCalls,
  isGroupableToolCall,
  prepareGroupedHistory,
} from "./grouping";

function agentCall(
  id: string,
  detail: ToolCallDetail,
  options: { name?: string; status?: "running" | "completed" } = {},
): ToolCallItem {
  return {
    kind: "tool_call",
    id,
    timestamp: new Date(1),
    payload: {
      source: "agent",
      data: {
        provider: "codex",
        callId: id,
        name: options.name ?? detail.type,
        status: options.status ?? "completed",
        error: null,
        detail,
      },
    },
  };
}

function message(id: string): StreamItem {
  return { kind: "assistant_message", id, text: id, timestamp: new Date(1) };
}

describe("tool call grouping", () => {
  it("normalizes orchestrator calls and excludes plan and speak tools", () => {
    const orchestrator: ToolCallItem = {
      kind: "tool_call",
      id: "orchestrator-1",
      timestamp: new Date(1),
      payload: {
        source: "orchestrator",
        data: {
          toolCallId: "orchestrator-1",
          toolName: "Bash",
          arguments: { command: "pwd" },
          result: { output: "/repo" },
          status: "completed",
        },
      },
    };
    const plan = agentCall("plan-1", { type: "plan", text: "Ship it" });
    const speak = agentCall("speak-1", { type: "shell", command: "say" }, { name: "Speak" });

    expect(describeToolCall(orchestrator)).toEqual({
      detail: { type: "unknown", input: { command: "pwd" }, output: { output: "/repo" } },
      name: "Bash",
      status: "completed",
      error: undefined,
    });
    expect(isGroupableToolCall(orchestrator)).toBe(true);
    expect(isGroupableToolCall(plan)).toBe(false);
    expect(isGroupableToolCall(speak)).toBe(false);
  });

  it("keeps canonical history unchanged while replacing consecutive calls with one host", () => {
    const first = agentCall("call-1", { type: "shell", command: "git status" });
    const second = agentCall("call-2", { type: "read", filePath: "/repo/a.ts" });
    const note = message("note");
    const tail = [first, second, note];

    const grouped = prepareGroupedHistory({
      tail,
      buildGroup: (run) => ({ ids: run.calls.map((call) => call.id), sealed: run.isSealed }),
    });

    expect(tail).toEqual([first, second, note]);
    expect(grouped.tail).toEqual([{ ...second, id: first.id }, note]);
    expect(grouped.groupsByHostId.get(first.id)).toEqual({
      ids: [first.id, second.id],
      sealed: true,
    });
    expect(grouped.pendingCalls).toEqual([]);
  });

  it("keeps a running call in the live head when history is empty", () => {
    const liveCall = agentCall("live-1", { type: "shell", command: "two" }, { status: "running" });
    const history = prepareGroupedHistory({
      tail: [],
      buildGroup: (run) => ({ ids: run.calls.map((call) => call.id), sealed: run.isSealed }),
    });

    const result = groupLiveToolCalls({
      history,
      head: [liveCall],
      isTurnActive: false,
      buildGroup: (run) => ({ ids: run.calls.map((call) => call.id), sealed: run.isSealed }),
    });

    expect(result.head).toEqual([liveCall]);
    expect(result.groupsByHostId.size).toBe(0);
    expect(result.historyGroupUpdatesByHostId.size).toBe(0);
  });
});
