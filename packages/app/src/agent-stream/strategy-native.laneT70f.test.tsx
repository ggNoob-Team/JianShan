import React from "react";
import { describe, expect, it } from "vitest";
import { createNativeStreamStrategy } from "./strategy-native";
import type { StreamItem } from "@/types/stream";

const assistant = (id: string, text: string): StreamItem => ({
  kind: "assistant_message",
  id,
  text,
  timestamp: new Date(1000),
});
const user = (id: string, text: string): StreamItem => ({
  kind: "user_message",
  id,
  text,
  timestamp: new Date(1000),
});

describe("native stream strategy lane T behavior", () => {
  it("keeps native history and live lanes inverted while traversing assistant responses in order", () => {
    const strategy = createNativeStreamStrategy();
    const tail = [assistant("a1", "first"), user("u1", "prompt"), assistant("a2", "second")];
    const head = [assistant("h1", "live one"), assistant("h2", "live two")];

    expect(strategy.orderTail(tail).map((item) => item.id)).toEqual(["a1", "u1", "a2"]);
    expect(strategy.orderHead(head).map((item) => item.id)).toEqual(["h1", "h2"]);
    expect(strategy.getHistoryLiveBoundaryIndex(tail)).toBe(2);
    expect(strategy.getLiveHeadHistoryBoundaryIndex(head)).toBe(0);
    expect(strategy.getLatestItemIndex(tail)).toBe(2);
    expect(strategy.collectAssistantResponseContent(tail, 2)).toBe("second");
    expect(strategy.getNeighborItem(tail, 1, "above")?.id).toBe("a1");
    expect(strategy.getNeighborItem(tail, 1, "below")?.id).toBe("a2");
  });

  it("uses inverted list transport rules and native bottom geometry", () => {
    const strategy = createNativeStreamStrategy();
    expect(strategy.shouldUseVirtualizedList()).toBe(true);
    expect(strategy.shouldAnchorBottomOnContentSizeChange()).toBe(false);
    expect(strategy.shouldAnimateManualScrollToBottom()).toBe(true);
    expect(strategy.getBottomOffset({ contentHeight: 900, viewportHeight: 400 })).toBe(500);
    expect(
      strategy.isNearBottom({
        contentHeight: 900,
        viewportHeight: 400,
        offsetY: 500,
        threshold: 16,
      }),
    ).toBe(true);
    expect(
      strategy.isNearBottom({
        contentHeight: 900,
        viewportHeight: 400,
        offsetY: 480,
        threshold: 16,
      }),
    ).toBe(false);
    expect(strategy.getBottomAnchorTransportBehavior()).toEqual({
      verificationDelayFrames: 2,
      verificationRetryMode: "recheck",
    });
  });

  it("places native edge content before or after rows according to the inverted contract", () => {
    const strategy = createNativeStreamStrategy();
    const header = <div>slot</div>;
    expect(strategy.getEdgeSlotProps(header, 24)).toEqual({
      ListFooterComponent: header,
      ListFooterComponentStyle: { marginTop: 24 },
    });
    expect(strategy.getFrameChildOrder()).toBe("content-then-footer");
    expect(strategy.shouldDisableParentScrollOnInlineDetailsExpansion()).toBe(false);
  });
});
