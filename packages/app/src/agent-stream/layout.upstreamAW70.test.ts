import { describe, expect, it } from "vitest";
import type { StreamItem } from "@/types/stream";
import {
  layoutStream,
  type StreamLayout,
  type StreamLayoutItem,
  type StreamToolSequence,
} from "./layout";
import {
  orderHeadForStreamRenderStrategy,
  orderTailForStreamRenderStrategy,
  type StreamStrategy,
} from "./strategy";
import { resolveStreamRenderStrategy } from "./strategy-resolver";

function timestamp(seed: number): Date {
  return new Date(`2026-12-30T00:00:${seed.toString().padStart(2, "0")}.000Z`);
}

function userMessage(
  id: string,
  seed: number,
  turnId: string,
): Extract<StreamItem, { kind: "user_message" }> {
  return { kind: "user_message", id, text: id, timestamp: timestamp(seed), turnId };
}

function assistantMessage(
  id: string,
  seed: number,
  turnId: string,
): Extract<StreamItem, { kind: "assistant_message" }> {
  return { kind: "assistant_message", id, text: id, timestamp: timestamp(seed), turnId };
}

function thought(
  id: string,
  seed: number,
  turnId: string,
): Extract<StreamItem, { kind: "thought" }> {
  return { kind: "thought", id, text: id, timestamp: timestamp(seed), turnId, status: "ready" };
}

function toolCall(
  id: string,
  seed: number,
  turnId: string,
): Extract<StreamItem, { kind: "tool_call" }> {
  return {
    kind: "tool_call",
    id,
    timestamp: timestamp(seed),
    turnId,
    payload: {
      source: "orchestrator",
      data: {
        toolCallId: id,
        toolName: "Shell",
        arguments: "echo hi",
        result: null,
        status: "completed",
      },
    },
  };
}

function strategyFor(platform: "web" | "android"): StreamStrategy {
  return resolveStreamRenderStrategy({ platform, isMobileBreakpoint: false });
}

function layoutFor(input: {
  platform: "web" | "android";
  history?: StreamItem[];
  liveHead?: StreamItem[];
  isTurnActive?: boolean;
  timingIds?: string[];
}): StreamLayout {
  const strategy = strategyFor(input.platform);
  const timing = new Map(
    (input.timingIds ?? []).map((id) => [id, { completedAt: timestamp(20), durationMs: 1200 }]),
  );
  return layoutStream({
    strategy,
    isTurnActive: input.isTurnActive ?? false,
    history: orderTailForStreamRenderStrategy({
      strategy,
      streamItems: input.history ?? [],
    }),
    liveHead: orderHeadForStreamRenderStrategy({
      strategy,
      streamHead: input.liveHead ?? [],
    }),
    timingByItemId: timing,
  });
}

function findLayoutItem(layout: StreamLayout, id: string): StreamLayoutItem {
  const item = [...layout.history, ...layout.liveHead].find(
    (candidate) => candidate.item.id === id,
  );
  if (!item) throw new Error(`Missing layout item ${id}`);
  return item;
}

function sequenceById(layout: StreamLayout): Record<string, StreamToolSequence> {
  return Object.fromEntries(
    [...layout.history, ...layout.liveHead]
      .filter((row) => row.toolSequence !== "none")
      .map((row) => [row.item.id, row.toolSequence]),
  );
}

function footerIds(layout: StreamLayout): string[] {
  return [
    ...layout.history.flatMap((row) => (row.completedFooter ? [row.completedFooter.itemId] : [])),
    ...layout.liveHead.flatMap((row) => (row.completedFooter ? [row.completedFooter.itemId] : [])),
    ...(layout.auxiliaryTurnFooter ? [layout.auxiliaryTurnFooter.itemId] : []),
  ];
}

describe("layoutStream upstream AW contract", () => {
  it.each(["web", "android"] as const)(
    "returns empty segments without inventing a footer or mutating empty input on %s",
    (platform) => {
      const history: StreamItem[] = [];
      const liveHead: StreamItem[] = [];
      const layout = layoutFor({ platform, history, liveHead });

      expect(layout).toEqual({ history: [], liveHead: [], auxiliaryTurnFooter: null });
      expect(history).toEqual([]);
      expect(liveHead).toEqual([]);
    },
  );

  it.each(["web", "android"] as const)(
    "connects history and live-head boundaries while preserving each render phase on %s",
    (platform) => {
      const history = [
        userMessage("old-prompt", 1, "old-turn"),
        assistantMessage("old-answer", 2, "old-turn"),
      ];
      const liveHead = [
        userMessage("new-prompt", 3, "new-turn"),
        thought("new-thought", 4, "new-turn"),
      ];
      const layout = layoutFor({ platform, history, liveHead, isTurnActive: true });
      const oldAnswer = findLayoutItem(layout, "old-answer");
      const newPrompt = findLayoutItem(layout, "new-prompt");
      const newThought = findLayoutItem(layout, "new-thought");

      expect(layout.history).toHaveLength(2);
      expect(layout.liveHead).toHaveLength(2);
      expect(oldAnswer.belowItem?.id).toBe("new-prompt");
      expect(newPrompt.aboveItem?.id).toBe("old-answer");
      expect(newPrompt.phase).toBe("streaming");
      expect(newThought.phase).toBe("streaming");
      expect(newThought.belowItem).toBeNull();
      expect(newThought.frameOrder).toBe(strategyFor(platform).getFrameChildOrder());
      expect(layout.auxiliaryTurnFooter).toBeNull();
    },
  );

  it.each(["web", "android"] as const)(
    "classifies contiguous tool rows as first, middle, and last while isolating turns on %s",
    (platform) => {
      const layout = layoutFor({
        platform,
        history: [
          userMessage("prompt", 1, "turn"),
          toolCall("tool-1", 2, "turn"),
          thought("thought-1", 3, "turn"),
          toolCall("tool-2", 4, "turn"),
          userMessage("next-prompt", 5, "next-turn"),
        ],
      });

      expect(sequenceById(layout)).toEqual({
        "tool-1": "first",
        "thought-1": "middle",
        "tool-2": "last",
      });
      expect(findLayoutItem(layout, "tool-2").isLastInToolSequence).toBe(true);
      expect(findLayoutItem(layout, "next-prompt").toolSequence).toBe("none");
    },
  );

  it.each(["web", "android"] as const)(
    "places the completed footer after trailing live tools and suppresses it for an active turn on %s",
    (platform) => {
      const history = [userMessage("prompt", 1, "turn"), assistantMessage("answer", 2, "turn")];
      const liveHead = [toolCall("tool", 3, "turn")];
      const complete = layoutFor({ platform, history, liveHead, timingIds: ["answer"] });
      const active = layoutFor({
        platform,
        history,
        liveHead,
        isTurnActive: true,
        timingIds: ["answer"],
      });

      expect(complete.auxiliaryTurnFooter).toMatchObject({ itemId: "answer", startIndex: 1 });
      expect(complete.auxiliaryTurnFooter?.timing).toEqual({
        completedAt: timestamp(20),
        durationMs: 1200,
      });
      expect(footerIds(complete)).toEqual(["answer"]);
      expect(active.auxiliaryTurnFooter).toBeNull();
      expect(footerIds(active)).toEqual([]);
    },
  );

  it.each(["web", "android"] as const)(
    "keeps a retired history turn's footer separate from the current live turn footer on %s",
    (platform) => {
      const retiredAnswer = assistantMessage("retired-answer", 2, "retired-turn");
      const currentAnswer = assistantMessage("current-answer", 5, "current-turn");
      const layout = layoutFor({
        platform,
        history: [userMessage("retired-prompt", 1, "retired-turn"), retiredAnswer],
        liveHead: [
          userMessage("current-prompt", 3, "current-turn"),
          currentAnswer,
          toolCall("current-tool", 6, "current-turn"),
        ],
        timingIds: [retiredAnswer.id, currentAnswer.id],
      });

      expect(findLayoutItem(layout, retiredAnswer.id).completedFooter?.itemId).toBe(
        retiredAnswer.id,
      );
      expect(layout.auxiliaryTurnFooter?.itemId).toBe(currentAnswer.id);
      expect(footerIds(layout)).toEqual([retiredAnswer.id, currentAnswer.id]);
      expect(findLayoutItem(layout, retiredAnswer.id).belowItem?.id).toBe("current-prompt");
    },
  );

  it.each(["web", "android"] as const)(
    "does not mutate source arrays and preserves reusable row identity when render inputs are unchanged on %s",
    (platform) => {
      const history = [userMessage("prompt", 1, "turn"), assistantMessage("answer", 2, "turn")];
      const liveHead = [thought("thought", 3, "turn")];
      const historySnapshot = history.slice();
      const liveHeadSnapshot = liveHead.slice();
      const first = layoutFor({ platform, history, liveHead, isTurnActive: true });
      const second = layoutFor({ platform, history, liveHead, isTurnActive: true });

      expect(history).toEqual(historySnapshot);
      expect(liveHead).toEqual(liveHeadSnapshot);
      expect(first.history).toBe(second.history);
      expect(first.liveHead[0]).toBe(second.liveHead[0]);
      expect(first.history[0].item).toBe(history[0]);
      expect(first.liveHead[0].item).toBe(liveHead[0]);
    },
  );

  it("recomputes the cached history boundary when the live turn changes", () => {
    const strategy = strategyFor("web");
    const history = orderTailForStreamRenderStrategy({
      strategy,
      streamItems: [assistantMessage("answer", 1, "old-turn")],
    });
    const firstLiveHead = orderHeadForStreamRenderStrategy({
      strategy,
      streamHead: [userMessage("old-next", 2, "old-next-turn")],
    });
    const secondLiveHead = orderHeadForStreamRenderStrategy({
      strategy,
      streamHead: [userMessage("new-next", 3, "new-next-turn")],
    });
    const first = layoutStream({
      strategy,
      history,
      liveHead: firstLiveHead,
      isTurnActive: true,
      timingByItemId: new Map(),
    });
    const second = layoutStream({
      strategy,
      history,
      liveHead: secondLiveHead,
      isTurnActive: true,
      timingByItemId: new Map(),
    });

    expect(first.history[0].belowItem?.id).toBe("old-next");
    expect(second.history[0].belowItem?.id).toBe("new-next");
    expect(second.history[0]).not.toBe(first.history[0]);
  });
});
