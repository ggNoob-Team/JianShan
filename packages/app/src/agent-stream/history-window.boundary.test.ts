import { describe, expect, it } from "vitest";
import type { StreamItem } from "@/types/stream";
import { findMountedWindowStart } from "./history-window";

function user(id: string): StreamItem {
  return {
    kind: "user_message",
    id,
    text: id,
    timestamp: new Date(1),
  };
}

function assistant(id: string): StreamItem {
  return {
    kind: "assistant_message",
    id,
    text: id,
    timestamp: new Date(1),
  };
}

describe("findMountedWindowStart", () => {
  it("keeps the whole stream when it already fits the mounted budget", () => {
    const items = [user("u1"), assistant("a1")];

    expect(findMountedWindowStart({ items, minMountedCount: items.length })).toBe(0);
  });

  it("backs up to the user message that starts the retained turn", () => {
    const items = [user("u1"), assistant("a1"), user("u2"), assistant("a2"), assistant("a3")];

    expect(findMountedWindowStart({ items, minMountedCount: 2 })).toBe(2);
  });

  it("does not back up past the beginning when the retained suffix has no user message", () => {
    const items = [assistant("a1"), assistant("a2"), assistant("a3")];

    expect(findMountedWindowStart({ items, minMountedCount: 1 })).toBe(0);
  });
});
