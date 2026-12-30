import { describe, expect, it } from "vitest";
import { dragStateInitial, dragStateReducer } from "./drag-reducer";
import { movedItemKey } from "./native-drop";
import { reorderItemsOnDragEnd } from "./reorder-items";

const rows = [
  { id: "one", label: "One" },
  { id: "two", label: "Two" },
  { id: "three", label: "Three" },
];
const key = (row: (typeof rows)[number]) => row.id;

describe("drag reorder upstream behavior", () => {
  it("moves the active row into the hovered slot and rejects boundary no-ops", () => {
    expect(
      reorderItemsOnDragEnd({ items: rows, activeId: "one", overId: "three", keyExtractor: key }),
    ).toEqual([rows[1], rows[2], rows[0]]);
    expect(
      reorderItemsOnDragEnd({ items: rows, activeId: "one", overId: "one", keyExtractor: key }),
    ).toBeNull();
    expect(
      reorderItemsOnDragEnd({ items: rows, activeId: "missing", overId: "two", keyExtractor: key }),
    ).toBeNull();
    expect(
      reorderItemsOnDragEnd({ items: rows, activeId: "one", overId: null, keyExtractor: key }),
    ).toBeNull();
  });

  it("reports only a native drop that actually changed slots", () => {
    expect(movedItemKey({ data: rows, from: 0, to: 2 }, key)).toBe("three");
    expect(movedItemKey({ data: rows, from: 1, to: 1 }, key)).toBeNull();
  });

  it("clears active and dropped state on cancel and keeps the dropped order metadata", () => {
    const started = dragStateReducer(dragStateInitial<(typeof rows)[number]>(), {
      type: "start",
      id: "one",
      items: rows,
    });
    expect(started).toEqual({ activeId: "one", dragItems: rows, dropped: null });

    const dropped = dragStateReducer(started, {
      type: "drop",
      dropped: { order: ["two", "three", "one"], replaces: ["one", "two", "three"] },
    });
    expect(dropped).toEqual({
      activeId: null,
      dragItems: null,
      dropped: { order: ["two", "three", "one"], replaces: ["one", "two", "three"] },
    });
    expect(dragStateReducer(dropped, { type: "clear" })).toEqual(dragStateInitial());
  });
});
