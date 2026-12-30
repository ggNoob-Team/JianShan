import { describe, expect, it } from "vitest";
import { CursorError, SortablePager, compareValues } from "./sortable-pager.js";

interface Row {
  id: string;
  name: string;
  score: number | null;
}
const pager = new SortablePager<Row, "name" | "score">({
  validKeys: ["name", "score"],
  defaultSort: [{ key: "name", direction: "asc" }],
  label: "rows",
  getId: (row) => row.id,
  getSortValue: (row, key) => row[key],
});

describe("sortable pager behavior", () => {
  it("deduplicates requested sort keys and falls back to defaults", () => {
    expect(
      pager.normalizeSort([
        { key: "score", direction: "desc" },
        { key: "score", direction: "asc" },
      ]),
    ).toEqual([{ key: "score", direction: "desc" }]);
    expect(pager.normalizeSort(undefined)).toEqual([{ key: "name", direction: "asc" }]);
  });

  it("compares nulls, descending values, and id tie-breakers", () => {
    expect(compareValues(null, 1)).toBeLessThan(0);
    expect(compareValues(2, 1)).toBeGreaterThan(0);
    const sort = [{ key: "score", direction: "desc" }] as const;
    expect(
      pager.compare({ id: "a", name: "a", score: 2 }, { id: "b", name: "b", score: 1 }, sort),
    ).toBeLessThan(0);
    expect(
      pager.compare({ id: "a", name: "a", score: 1 }, { id: "b", name: "b", score: 1 }, sort),
    ).toBeLessThan(0);
  });

  it("round-trips valid cursors and rejects a cursor for another sort", () => {
    const sort = [{ key: "name", direction: "asc" }] as const;
    const token = pager.encode({ id: "row-1", name: "Ada", score: 10 }, sort);
    expect(pager.decode(token, sort)).toMatchObject({ id: "row-1", values: { name: "Ada" } });
    expect(() => pager.decode(token, [{ key: "score", direction: "asc" }])).toThrow(CursorError);
  });
});
