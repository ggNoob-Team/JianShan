import { describe, expect, it } from "vitest";
import type { DreamDirectionGraphEdge } from "./direction-model";
import { buildDreamDirectionOverlayPath, projectDreamDirectionPoint } from "./direction-overlay";

const camera = {
  transform: { scale: 2, x: 20, y: -10 },
  contentSize: { width: 400, height: 200 },
  fittedContent: { width: 400, height: 200 },
  viewport: { width: 800, height: 600 },
};

describe("dream direction edge overlay", () => {
  it("projects graph coordinates into the viewport transform", () => {
    expect(projectDreamDirectionPoint({ x: 200, y: 100 }, camera)).toEqual({ x: 420, y: 290 });
  });

  it("projects curved edge control points without inheriting the content scale", () => {
    const edge: DreamDirectionGraphEdge = {
      id: "edge-1",
      from: "a",
      to: "b",
      kind: "direction",
      dimmed: false,
      routeActive: true,
      path: "",
      points: [
        { x: 200, y: 100 },
        { x: 200, y: 50 },
        { x: 300, y: 150 },
        { x: 300, y: 100 },
      ],
    };

    expect(buildDreamDirectionOverlayPath(edge, camera)).toBe(
      "M 420 290 C 420 190, 620 390, 620 290",
    );
  });

  it("projects graph coordinates through the fitted content scale before viewport zoom", () => {
    expect(
      projectDreamDirectionPoint(
        { x: 200, y: 100 },
        {
          transform: { scale: 1, x: 0, y: 0 },
          contentSize: { width: 400, height: 200 },
          fittedContent: { width: 200, height: 100 },
          viewport: { width: 800, height: 600 },
        },
      ),
    ).toEqual({ x: 400, y: 300 });
  });
});
