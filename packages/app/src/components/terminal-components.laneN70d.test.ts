import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_FOCUS_CLAIM_STATE,
  canRequestFocusClaim,
  reconcileFocusClaim,
  resolveTerminalResizeClaim,
  settleFocusClaim,
} from "./terminal-pane-focus-claim";
import { createTerminalResizeDebouncer } from "./terminal-resize-debouncer";
import { TerminalStreamRouter } from "../../../client/src/terminal-stream-router";
import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
  encodeTerminalStreamFrame,
} from "@getpaseo/protocol/binary-frames/terminal-wire";

function decodeTerminalFrame(frame: Uint8Array) {
  const decoded = decodeTerminalStreamFrame(frame);
  if (!decoded) throw new Error("expected a valid terminal stream frame");
  return decoded;
}

describe("terminal component lifecycle policies", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("drops a focus claim when its pane disappears and ignores stale settlements", () => {
    const requested = reconcileFocusClaim(EMPTY_FOCUS_CLAIM_STATE, {
      key: "server:workspace:pane",
      canRequest: true,
    });
    expect(requested).toEqual({
      state: { claimedKey: null, requestedKey: "server:workspace:pane" },
      shouldRequest: true,
    });
    expect(
      settleFocusClaim(requested.state, {
        key: "other:pane",
        sent: true,
      }),
    ).toEqual(requested.state);
    expect(
      reconcileFocusClaim(requested.state, {
        key: null,
        canRequest: false,
      }),
    ).toEqual({ state: EMPTY_FOCUS_CLAIM_STATE, shouldRequest: false });
  });

  it("requires every visibility and ownership gate before claiming or updating size", () => {
    const ready = {
      isWorkspaceFocused: true,
      isPaneFocused: true,
      isAppActivelyVisible: true,
      isClientReady: true,
      isConnected: true,
      isRendererReady: true,
    };
    expect(canRequestFocusClaim(ready)).toBe(true);
    expect(canRequestFocusClaim({ ...ready, isAppActivelyVisible: false })).toBe(false);
    expect(
      resolveTerminalResizeClaim({
        size: { rows: 30, cols: 100 },
        previousSentSize: { rows: 24, cols: 80 },
        shouldClaim: false,
        forceClaim: false,
        supportsTerminalSizeOwnership: true,
        readiness: { ...ready, isWorkspaceFocused: false },
      }),
    ).toEqual({ shouldSend: false, intent: "update" });
    expect(
      resolveTerminalResizeClaim({
        size: { rows: 30, cols: 100 },
        previousSentSize: { rows: 24, cols: 80 },
        shouldClaim: true,
        forceClaim: false,
        supportsTerminalSizeOwnership: false,
        readiness: ready,
      }),
    ).toEqual({ shouldSend: true, intent: "claim" });
  });

  it("coalesces resize bursts, preserves claim intent, and cancels pending work", () => {
    vi.useFakeTimers();
    const emitted: Array<{
      rows: number;
      cols: number;
      shouldClaim: boolean;
      forceClaim?: boolean;
    }> = [];
    const debouncer = createTerminalResizeDebouncer({
      delayMs: 50,
      emit: (resize) => emitted.push(resize),
    });

    debouncer.schedule({ rows: 24, cols: 80, shouldClaim: false });
    debouncer.schedule({ rows: 30, cols: 100, shouldClaim: true, forceClaim: true });
    vi.advanceTimersByTime(49);
    expect(emitted).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(emitted).toEqual([{ rows: 30, cols: 100, shouldClaim: true, forceClaim: true }]);

    debouncer.schedule({ rows: 40, cols: 120, shouldClaim: true });
    debouncer.cancel();
    vi.advanceTimersByTime(100);
    expect(emitted).toHaveLength(1);
  });

  it("delivers a terminal stream only to the currently mounted generation", () => {
    const router = new TerminalStreamRouter();
    const oldEvents: string[] = [];
    const currentEvents: string[] = [];
    const detachOld = router.attach("sub-old", "terminal-a", 3, (event) => {
      oldEvents.push(event.type);
    });
    detachOld();
    router.attach("sub-new", "terminal-a", 3, (event) => {
      currentEvents.push(event.type);
    });

    router.handleFrame(
      decodeTerminalFrame(
        encodeTerminalStreamFrame({
          opcode: TerminalStreamOpcode.Output,
          slot: 3,
          payload: "ready",
        }),
      ),
    );

    expect(oldEvents).toEqual([]);
    expect(currentEvents).toEqual(["output"]);
  });

  it("accepts only valid replay metadata for the mounted terminal generation", () => {
    const router = new TerminalStreamRouter();
    const events: string[] = [];
    router.attach("sub-1", "terminal-a", 1, (event) => {
      events.push(event.type === "replay" ? event.replay.type : event.type);
    });

    router.handleFrame(
      decodeTerminalFrame(
        encodeTerminalStreamFrame({
          opcode: TerminalStreamOpcode.ReplayBegin,
          slot: 1,
          payload: JSON.stringify({ rows: 24, cols: 80, retainedHistoryLines: 100 }),
        }),
      ),
    );
    router.handleFrame(
      decodeTerminalFrame(
        encodeTerminalStreamFrame({
          opcode: TerminalStreamOpcode.ReplayBegin,
          slot: 1,
          payload: JSON.stringify({ rows: 0, cols: 80, retainedHistoryLines: 100 }),
        }),
      ),
    );

    expect(events).toEqual(["begin"]);
  });
});
