import { describe, expect, it } from "vitest";
import {
  createEndHoldDistance,
  createNativeDisclosureHold,
  disclosureAnchor,
} from "./native-disclosure-hold";

function frameQueue() {
  let nextId = 1;
  const pending = new Map<number, () => void>();
  return {
    requestFrame(callback: () => void): number {
      const id = nextId++;
      pending.set(id, callback);
      return id;
    },
    cancelFrame(id: number): void {
      pending.delete(id);
    },
    flush(): void {
      const callbacks = [...pending.values()];
      pending.clear();
      callbacks.forEach((callback) => callback());
    },
  };
}

describe("upstream native disclosure positioning", () => {
  it("anchors a bottom trigger to the next row and the last row to content end", () => {
    const rows = [{ id: "header" }, { id: "message" }, { id: "footer" }];
    expect(disclosureAnchor(rows, "message", "bottom")).toEqual({ kind: "row", rowId: "footer" });
    expect(disclosureAnchor(rows, "footer", "bottom")).toEqual({ kind: "end" });
    expect(disclosureAnchor(rows, "message", "top")).toEqual({ kind: "row", rowId: "message" });
  });

  it("cancels a quiet-frame countdown without releasing and restarts after a size mutation", () => {
    const frames = frameQueue();
    let releases = 0;
    const hold = createNativeDisclosureHold({
      quietFrames: 2,
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
      onRelease: () => {
        releases += 1;
      },
    });
    hold.hold({ kind: "row", rowId: "turn-1" });
    frames.flush();
    hold.noteItemSizeChanged();
    hold.cancel();
    frames.flush();
    expect(hold.anchorRowId()).toBeNull();
    expect(releases).toBe(0);
  });

  it("lands a canceled next-frame toggle once, then keeps a later hold independent", () => {
    const frames = frameQueue();
    const applied: string[] = [];
    const hold = createNativeDisclosureHold({
      quietFrames: 2,
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
      onRelease: () => undefined,
    });
    hold.holdNextFrame(
      () => ({ kind: "row", rowId: "reply" }),
      (anchor) => applied.push(anchor.kind === "row" ? anchor.rowId : "end"),
    );
    hold.cancel();
    frames.flush();
    hold.hold({ kind: "row", rowId: "later" });
    expect(applied).toEqual(["reply"]);
    expect(hold.anchorRowId()).toBe("later");
  });

  it("clamps end distance permanently as content grows and shrinks", () => {
    const distance = createEndHoldDistance(120);
    distance.noteContentSize({ contentHeight: 500, viewportHeight: 300 });
    expect(distance.current()).toBe(120);
    distance.noteContentSize({ contentHeight: 350, viewportHeight: 300 });
    expect(distance.current()).toBe(50);
    distance.noteContentSize({ contentHeight: 900, viewportHeight: 300 });
    expect(distance.current()).toBe(50);
  });
});
