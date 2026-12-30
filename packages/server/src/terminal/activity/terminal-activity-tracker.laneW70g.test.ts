import { describe, expect, it, vi } from "vitest";

import { TerminalActivityTracker } from "./terminal-activity-tracker.js";

describe("TerminalActivityTracker lane W70g", () => {
  it("publishes meaningful transitions, preserves finished attention, and ignores duplicate state", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-28T12:00:00.000Z"));
    const tracker = new TerminalActivityTracker();
    const changes: Array<{
      current: ReturnType<TerminalActivityTracker["getSnapshot"]>;
      previous: ReturnType<TerminalActivityTracker["getSnapshot"]>;
    }> = [];
    const unsubscribe = tracker.onChange((current, previous) =>
      changes.push({ current, previous }),
    );

    expect(tracker.getSnapshot()).toEqual({
      state: null,
      attentionReason: null,
      changedAt: new Date("2026-12-28T12:00:00.000Z").getTime(),
    });
    tracker.set("working");
    vi.setSystemTime(new Date("2026-12-28T12:00:01.000Z"));
    tracker.set("idle");
    tracker.set("idle");
    expect(changes).toHaveLength(2);
    expect(changes[0]).toEqual({
      previous: {
        state: null,
        attentionReason: null,
        changedAt: new Date("2026-12-28T12:00:00.000Z").getTime(),
      },
      current: {
        state: "working",
        attentionReason: null,
        changedAt: new Date("2026-12-28T12:00:00.000Z").getTime(),
      },
    });
    expect(tracker.getSnapshot()).toEqual({
      state: "idle",
      attentionReason: "finished",
      changedAt: new Date("2026-12-28T12:00:01.000Z").getTime(),
    });
    unsubscribe();
    tracker.set("attention");
    expect(changes).toHaveLength(2);
    vi.useRealTimers();
  });

  it("maps explicit attention, clears attention exactly once, interrupts working, and disposes listeners", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-28T13:00:00.000Z"));
    const tracker = new TerminalActivityTracker();
    const snapshots: Array<ReturnType<TerminalActivityTracker["getSnapshot"]>> = [];
    tracker.onChange((snapshot) => snapshots.push(snapshot));

    tracker.set("attention");
    expect(tracker.getSnapshot()).toEqual({
      state: "idle",
      attentionReason: "needs_input",
      changedAt: new Date("2026-12-28T13:00:00.000Z").getTime(),
    });
    expect(tracker.clearAttention()).toBe(true);
    expect(tracker.clearAttention()).toBe(false);
    expect(tracker.getSnapshot()).toEqual({
      state: "idle",
      attentionReason: null,
      changedAt: new Date("2026-12-28T13:00:00.000Z").getTime(),
    });

    tracker.set("working");
    tracker.interrupt();
    expect(tracker.getSnapshot()).toEqual({
      state: null,
      attentionReason: null,
      changedAt: new Date("2026-12-28T13:00:00.000Z").getTime(),
    });
    tracker.interrupt();
    expect(snapshots).toHaveLength(4);
    tracker.dispose();
    tracker.set("working");
    expect(snapshots).toHaveLength(4);
    vi.useRealTimers();
  });
});
