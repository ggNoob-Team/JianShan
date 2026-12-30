import { describe, expect, it } from "vitest";
import type { AgentToolCallItem, StreamItem } from "@/types/stream";
import { deriveStreamTurnTiming } from "./turn-time";

const at = (seconds: number) =>
  new Date(`2026-12-30T00:00:${seconds.toString().padStart(2, "0")}.000Z`);

function user(id: string, seconds: number, turnId?: string): StreamItem {
  return {
    kind: "user_message",
    id,
    text: id,
    timestamp: at(seconds),
    ...(turnId ? { turnId } : {}),
  };
}

function assistant(id: string, seconds: number, turnId?: string): StreamItem {
  return {
    kind: "assistant_message",
    id,
    text: id,
    timestamp: at(seconds),
    ...(turnId ? { turnId } : {}),
  };
}

function tool(id: string, seconds: number, turnId?: string): AgentToolCallItem {
  return {
    kind: "tool_call",
    id,
    timestamp: at(seconds),
    ...(turnId ? { turnId } : {}),
    payload: {
      source: "agent",
      data: {
        provider: "codex",
        callId: id,
        name: "shell",
        status: "completed",
        error: null,
        detail: { type: "shell", command: "pwd", cwd: "/repo" },
      },
    },
  };
}

describe("deriveStreamTurnTiming upstream AT behavior", () => {
  it("assigns one completed timing to every row in each of several user/tool/reply turns", () => {
    const tail = [
      user("u1", 0),
      tool("tool-1", 3),
      assistant("a1", 7),
      user("u2", 10),
      tool("tool-2", 14),
      assistant("a2", 18),
    ];

    const result = deriveStreamTurnTiming({
      isTurnActive: false,
      activeTurnStartedAt: null,
      tail,
      head: [],
    });

    expect(result.runningStartedAt).toBeNull();
    expect(result.byItemId.get("tool-1")).toEqual({ completedAt: at(7), durationMs: 7_000 });
    expect(result.byItemId.get("a1")).toEqual({ completedAt: at(7), durationMs: 7_000 });
    expect(result.byItemId.get("tool-2")).toEqual({ completedAt: at(18), durationMs: 8_000 });
    expect(result.byItemId.get("a2")).toEqual({ completedAt: at(18), durationMs: 8_000 });
    expect(result.byItemId.has("u1")).toBe(false);
    expect(result.byItemId.has("u2")).toBe(false);
  });

  it("keeps an unfinished head out of completed timings while exposing the active start", () => {
    const startedAt = at(20);
    const tail = [user("u1", 0), assistant("a1", 7), user("u2", 10)];
    const head = [tool("tool-live", 14), assistant("a-live", 16)];

    const result = deriveStreamTurnTiming({
      isTurnActive: true,
      activeTurnStartedAt: startedAt,
      tail,
      head,
    });

    expect(result.runningStartedAt).toBe(startedAt);
    expect(result.byItemId.get("a1")).toEqual({ completedAt: at(7), durationMs: 7_000 });
    expect(result.byItemId.has("tool-live")).toBe(false);
    expect(result.byItemId.has("a-live")).toBe(false);
  });

  it("closes a replayed head when activity is no longer active and uses the head's final timestamp", () => {
    const tail = [user("u1", 0), assistant("a1", 7), user("u2", 10)];
    const head = [tool("tool-replayed", 14), assistant("a-replayed", 16)];

    const result = deriveStreamTurnTiming({
      isTurnActive: false,
      activeTurnStartedAt: null,
      tail,
      head,
    });

    expect(result.runningStartedAt).toBeNull();
    expect(result.byItemId.get("tool-replayed")).toEqual({
      completedAt: at(16),
      durationMs: 6_000,
    });
    expect(result.byItemId.get("a-replayed")).toEqual({
      completedAt: at(16),
      durationMs: 6_000,
    });
  });

  it("keeps the completed map stable for repeated identical replay input", () => {
    const tail = [user("u1", 0), tool("tool-1", 3), assistant("a1", 7)];
    const head = [user("u2", 10), assistant("a2", 12)];
    const input = {
      isTurnActive: false,
      activeTurnStartedAt: null,
      tail,
      head,
    };

    const first = deriveStreamTurnTiming(input);
    const second = deriveStreamTurnTiming(input);

    expect(second.byItemId).toBe(first.byItemId);
    expect(second.byItemId.get("tool-1")).toEqual({ completedAt: at(7), durationMs: 7_000 });
    expect(second.byItemId.get("a2")).toEqual({ completedAt: at(12), durationMs: 2_000 });
  });

  it("uses runtime turn IDs for autonomous rows that have no visible user prompt", () => {
    const result = deriveStreamTurnTiming({
      isTurnActive: false,
      activeTurnStartedAt: null,
      tail: [
        user("u1", 0, "turn-1"),
        assistant("a1", 4, "turn-1"),
        tool("tool-2", 9, "turn-2"),
        assistant("a2", 12, "turn-2"),
      ],
      head: [],
    });

    expect(result.byItemId.get("a1")).toEqual({ completedAt: at(4), durationMs: 4_000 });
    expect(result.byItemId.get("tool-2")).toEqual({ completedAt: at(12), durationMs: null });
    expect(result.byItemId.get("a2")).toEqual({ completedAt: at(12), durationMs: null });
  });

  it("clamps a response whose last timestamp precedes its prompt", () => {
    const result = deriveStreamTurnTiming({
      isTurnActive: false,
      activeTurnStartedAt: null,
      tail: [user("u-backwards", 20), assistant("a-backwards", 18)],
      head: [],
    });

    expect(result.byItemId.get("a-backwards")).toEqual({
      completedAt: at(18),
      durationMs: 0,
    });
  });
});
