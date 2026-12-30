import { describe, expect, it } from "vitest";
import { reviewBackgroundPaint, reviewDividerHeight, reviewGapTop } from "./review-paint";

describe("diff review paint geometry", () => {
  it("anchors a review block to the bottom of its diff row", () => {
    expect(reviewGapTop(100, 24, 72)).toBe(52);
    expect(reviewGapTop(0, 18, 18)).toBe(0);
  });

  it("uses the complete row height for the divider", () => {
    expect(reviewDividerHeight(0)).toBe(0);
    expect(reviewDividerHeight(36.5)).toBe(36.5);
  });

  it("returns the supplied paint surface without changing its identity", () => {
    const surface = { fill: "#123456", opacity: 0.5 };
    expect(reviewBackgroundPaint(surface)).toBe(surface);
  });
});
