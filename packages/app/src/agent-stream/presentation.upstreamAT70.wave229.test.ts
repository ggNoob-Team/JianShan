import { describe, expect, it } from "vitest";
import type { AgentMessage } from "@getpaseo/protocol/agent-message";
import type { StreamItem, ToolCallItem, UserMessageItem } from "@/types/stream";
import { createStreamPresentation } from "./presentation";

const timestamp = new Date("2026-12-30T00:00:00.000Z");

function user(id: string, text: string): UserMessageItem {
  return { kind: "user_message", id, text, timestamp };
}

function assistant(id: string, text: string, turnId?: string): StreamItem {
  return { kind: "assistant_message", id, text, timestamp, ...(turnId ? { turnId } : {}) };
}

function thought(id: string, status: "loading" | "ready", turnId = "turn-1"): StreamItem {
  return { kind: "thought", id, text: "Thinking", status, timestamp, turnId };
}

function tool(
  callId: string,
  name: string,
  status: "running" | "completed" = "completed",
  turnId = "turn-1",
): ToolCallItem {
  return {
    kind: "tool_call",
    id: `tool-${callId}`,
    timestamp,
    turnId,
    payload: {
      source: "agent",
      data: {
        provider: "codex",
        callId,
        name,
        status,
        error: null,
        detail: { type: "unknown", input: { callId }, output: null },
      },
    },
  };
}

type PresentationInput = Parameters<ReturnType<typeof createStreamPresentation>>[0];

const baseInput: PresentationInput = {
  tail: [],
  head: [],
  transform: undefined,
  display: "full",
  expandedTurnHostIds: new Set<string>(),
  isTurnActive: false,
};

function present(input: Partial<PresentationInput> = {}) {
  return createStreamPresentation()({ ...baseInput, ...input });
}

function incomingMessage(text: string): AgentMessage {
  return {
    event: "message",
    sender: { id: "worker-1", title: "Worker" },
    text,
  };
}

describe("stream presentation upstream Wave229 behavior", () => {
  it("normalizes the complete spoken-input envelope without mutating or reprojecting the source", () => {
    const source = user(
      "voice-1",
      "  <spoken-input>\nPlease inspect the diff.\n</spoken-input>\n<instruction>This message was spoken by the user. Use speak.</instruction>  ",
    );
    const factory = createStreamPresentation();
    const first = factory({
      ...baseInput,
      tail: [source],
    });
    const second = factory({
      ...baseInput,
      tail: [source],
    });

    expect(first.tail).toEqual([{ ...source, text: "Please inspect the diff." }]);
    expect(first.tail[0]).not.toBe(source);
    expect(second.tail[0]).toBe(first.tail[0]);
    expect(source.text).toContain("<spoken-input>");
  });

  it("leaves incomplete, quoted, and unrelated XML messages unchanged", () => {
    const items = [
      user("incomplete", "<spoken-input>unfinished"),
      user("quoted", "Example: <spoken-input>keep this</spoken-input>"),
      user("other", "<instruction>not a spoken envelope</instruction>"),
    ];

    const result = present({ tail: items });

    expect(result.tail).toEqual(items);
    expect(result.tail[0]).toBe(items[0]);
    expect(result.tail[1]).toBe(items[1]);
    expect(result.tail[2]).toBe(items[2]);
  });

  it("projects incoming agent messages into attributed user bubbles and preserves identity", () => {
    const source = tool("message-1", "agent_message");
    if (source.payload.source !== "agent") throw new Error("Expected an agent tool call");
    source.payload.data.agentMessage = incomingMessage("Please review the generated patch.");
    source.timelineCursor = { epoch: "epoch-1", seq: 7, anchorSeq: 7 };

    const result = present({ tail: [source] });

    expect(result.tail).toEqual([
      {
        kind: "user_message",
        id: source.id,
        turnId: source.turnId,
        timelineCursor: source.timelineCursor,
        timestamp,
        text: "Please review the generated patch.",
        sender: { id: "worker-1", title: "Worker" },
      },
    ]);
  });

  it("maps legacy agent notification metadata once and keeps ordinary completed notifications compact", () => {
    const legacy = tool("legacy-1", "agent_message");
    if (legacy.payload.source !== "agent") throw new Error("Expected an agent tool call");
    legacy.payload.data.agentMessage = {
      event: "finished",
      sender: { id: "worker-1", title: "Worker" },
      text: "Finished the task",
    };
    legacy.payload.data.detail = { type: "plain_text", text: "Finished the task", icon: "bot" };

    const factory = createStreamPresentation();
    const first = factory({ ...baseInput, tail: [legacy] });
    const second = factory({ ...baseInput, tail: [legacy] });

    expect(first.tail).toHaveLength(1);
    expect(first.tail[0]).toMatchObject({
      kind: "tool_call",
      payload: {
        source: "agent",
        data: {
          callId: "legacy-1",
          name: "agent_finished",
          status: "completed",
          error: null,
          detail: { type: "plain_text", text: "Finished the task", icon: "bot" },
        },
      },
    });
    expect(second.tail[0]).toBe(first.tail[0]);
  });

  it("hides plan approval controls from full and overview projections while retaining other tools", () => {
    const exitPlan = tool("plan-1", "ExitPlanMode", "completed");
    const runningApproval = tool("approval-1", "plan_approval", "running");
    const read = tool("read-1", "Read", "completed");

    const full = present({ tail: [exitPlan, runningApproval, read] });
    expect(full.tail.map((item) => item.id)).toEqual([read.id]);

    const overview = present({
      display: "collapseToolCalls",
      tail: [exitPlan, runningApproval, read],
    });
    expect(overview.tail.map((item) => item.id)).toEqual([read.id]);
    expect(overview.groupsByHostId.size).toBe(0);
  });

  it("finalizes inactive live rows but keeps the active history thought streaming after cache restore", () => {
    const cachedThought = thought("cached", "loading", "turn-1");
    const inactiveHead = [thought("head-idle", "loading", "turn-1")];
    const inactive = present({ tail: [], head: inactiveHead, isTurnActive: false });
    expect(inactive.head).toMatchObject([{ id: "head-idle", status: "ready" }]);

    const retained = present({
      tail: [cachedThought],
      head: [],
      isTurnActive: true,
      activeTurnId: "turn-1",
    });
    expect(retained.tail).toMatchObject([{ id: "cached", status: "loading" }]);

    const anotherTurn = present({
      tail: [cachedThought],
      head: [],
      isTurnActive: true,
      activeTurnId: "turn-2",
    });
    expect(anotherTurn.tail).toMatchObject([{ id: "cached", status: "ready" }]);
  });

  it("folds completed work, keeps the latest open turn visible, and reveals raw rows when expanded", () => {
    const tail: StreamItem[] = [
      user("prompt", "Work"),
      thought("thought", "ready"),
      tool("read", "Read"),
      assistant("reply", "Done"),
    ];
    const factory = createStreamPresentation();
    const options = {
      tail,
      display: "collapseTurns" as const,
      isTurnActive: false,
      expandedTurnHostIds: new Set<string>(),
    };
    const collapsed = factory({ ...baseInput, ...options });
    expect(collapsed.tail.map((item) => item.id)).toEqual([
      "prompt",
      "turn-summary:prompt",
      "reply",
    ]);
    expect(collapsed.turns.summaryRowsByHostId.get("prompt")).toMatchObject({ expanded: false });

    const expanded = factory({
      ...baseInput,
      ...options,
      expandedTurnHostIds: new Set(["prompt"]),
    });
    expect(expanded.tail.map((item) => item.id)).toEqual([
      "prompt",
      "turn-summary:prompt",
      "thought",
      "tool-read",
      "reply",
    ]);
    expect(expanded.turns.nestedItemIds).toEqual(new Set(["thought", "tool-read"]));
    expect(expanded.groupsByHostId.has("tool-read")).toBe(false);

    const open = factory({
      ...baseInput,
      ...options,
      head: [assistant("live", "streaming", "turn-2")],
      isTurnActive: true,
      activeTurnId: "turn-2",
    });
    expect(open.tail).toContainEqual(expect.objectContaining({ id: "reply" }));
    expect(open.head).toContainEqual(expect.objectContaining({ id: "live" }));
  });

  it("returns reading replacements for folded rows and clears them when the turn is expanded", () => {
    const tail: StreamItem[] = [
      user("prompt", "Work"),
      tool("command", "Bash"),
      assistant("reply", "Done"),
    ];
    const factory = createStreamPresentation();
    const closed = factory({
      ...baseInput,
      tail,
      display: "collapseTurns",
      expandedTurnHostIds: new Set<string>(),
    });
    expect(closed.readingRowReplacements.get("tool-command")).toBe("prompt");

    const opened = factory({
      ...baseInput,
      tail,
      display: "collapseTurns",
      expandedTurnHostIds: new Set(["prompt"]),
    });
    expect(opened.readingRowReplacements.get("tool-command")).toBeUndefined();
  });
});
