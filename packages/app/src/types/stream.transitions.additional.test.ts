import { describe, expect, it } from "vitest";
import type { AgentStreamEventPayload } from "@getpaseo/protocol/messages";
import { reduceStreamUpdate, type StreamItem } from "./stream";

describe("stream transition boundaries", () => {
  it("merges repeated assistant chunks at a stable message identity", () => {
    const event: AgentStreamEventPayload = {
      type: "timeline",
      provider: "codex",
      item: { type: "assistant_message", text: "hello", messageId: "message-1" },
    };
    const first = reduceStreamUpdate([], event, new Date("2026-12-28T00:00:00.000Z"));
    const replay = reduceStreamUpdate(first, event, new Date("2026-12-28T00:00:01.000Z"));

    expect(replay).toHaveLength(1);
    expect(replay[0]).toMatchObject({
      kind: "assistant_message",
      id: "message-1",
      text: "hellohello",
    });
  });

  it("finalizes streamed reasoning when a turn fails without adding a synthetic failure row", () => {
    const started = reduceStreamUpdate(
      [],
      { type: "turn_started", provider: "codex" },
      new Date("2026-12-28T00:00:00.000Z"),
    );
    const reasoning = reduceStreamUpdate(
      started,
      {
        type: "timeline",
        provider: "codex",
        item: { type: "reasoning", text: "Checking the workspace" },
      },
      new Date("2026-12-28T00:00:01.000Z"),
    );
    const failed = reduceStreamUpdate(
      reasoning,
      { type: "turn_failed", provider: "codex", error: "network disconnected" },
      new Date("2026-12-28T00:00:02.000Z"),
    );

    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
      kind: "thought",
      text: "Checking the workspace",
      status: "ready",
    });
    expect(failed.some((item: StreamItem) => item.kind === "notification")).toBe(false);
  });
});
