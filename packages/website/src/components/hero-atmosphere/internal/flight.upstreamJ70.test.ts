import { describe, expect, it } from "vitest";
import {
  createButterfly,
  fitToLayout,
  restingPose,
  stepButterfly,
  type Butterfly,
  type Perch,
  type Perches,
  type Pose,
  type Surroundings,
} from "./flight";
import { vec, type Vec } from "./geometry";
import type { Zone } from "./zone";

const ZONE: Zone = { x0: 16, x1: 300, y0: 108, y1: 604 };
const PERCH_A: Perch = { id: "a", heading: 20 };
const PERCH_B: Perch = { id: "b", heading: -30 };
const PERCHES: Perches = {
  list: [PERCH_A, PERCH_B],
  positionOf(id) {
    if (id === "a") return vec(150, 200);
    if (id === "b") return vec(120, 420);
    throw new Error(`Unknown perch: ${id}`);
  },
};

function createTestButterfly(
  overrides: Partial<Parameters<typeof createButterfly>[0]> = {},
): Butterfly {
  return createButterfly({
    perch: PERCH_A,
    position: PERCHES.positionOf(PERCH_A.id),
    seat: vec(0, 0),
    heading: 0,
    phase: 0,
    seed: 1.7,
    ...overrides,
  });
}

function world(
  b: Butterfly,
  cursor: Vec | null,
  overrides: Partial<Surroundings> = {},
): Surroundings {
  return {
    dt: 1 / 60,
    time: 0,
    cursor,
    cursorVelocity: vec(0, 0),
    zone: ZONE,
    perches: PERCHES,
    ...overrides,
  };
}

function run(
  b: Butterfly,
  frames: number,
  cursorAt: (index: number, butterfly: Butterfly) => Vec | null,
): Pose[] {
  const poses: Pose[] = [];
  for (let index = 0; index < frames; index += 1) {
    poses.push(stepButterfly(b, world(b, cursorAt(index, b), { time: index / 60 })));
  }
  return poses;
}

function distance(left: Vec, right: Vec): number {
  return Math.hypot(left.x - right.x, left.y - right.y);
}

describe("hero atmosphere flight public model", () => {
  it("creates a deterministic resting pose and keeps a calm butterfly seated", () => {
    const b = createTestButterfly({ seat: vec(3, -2), heading: 37 });
    const initial = restingPose(b);
    expect(initial).toEqual({ x: 150, y: 200, heading: 37, wings: [8, 8] });

    const poses = run(b, 240, () => null);
    expect(b.mode).toBe("perch");
    expect(poses.every((pose) => distance(pose, vec(153, 198)) < 3.1)).toBe(true);
    expect(poses.every((pose) => pose.wings[0] === pose.wings[1])).toBe(true);
    expect(Math.min(...poses.map((pose) => pose.wings[0]))).toBeLessThan(0.5);
    expect(Math.max(...poses.map((pose) => pose.wings[0]))).toBeGreaterThan(59.5);
  });

  it("enters flight for a nearby cursor, remains inside its zone, then settles after calm time", () => {
    const b = createTestButterfly();
    const cursorAt = (index: number, currentButterfly: Butterfly): Vec | null => {
      if (index < 12) return vec(currentButterfly.position.x, currentButterfly.position.y);
      return null;
    };
    const poses = run(b, 2_000, cursorAt);

    expect(poses.some((pose) => distance(pose, vec(153, 198)) > 20)).toBe(true);
    expect(poses.every((pose) => pose.x >= ZONE.x0 && pose.x <= ZONE.x1)).toBe(true);
    expect(poses.every((pose) => pose.y >= ZONE.y0 && pose.y <= ZONE.y1)).toBe(true);
    expect(b.mode).toBe("perch");
    expect([PERCH_A.id, PERCH_B.id]).toContain(b.perch.id);
    expect(distance(b.position, PERCHES.positionOf(b.perch.id))).toBeLessThan(1);
  });

  it("moves a perched butterfly with its leaf, chooses a replacement after layout loss, and reports no fit when none remain", () => {
    const shiftedPerches: Perches = {
      list: [PERCH_A, PERCH_B],
      positionOf(id) {
        if (id === "a") return vec(190, 210);
        if (id === "b") return vec(120, 420);
        throw new Error(`Unknown perch: ${id}`);
      },
    };
    const b = createTestButterfly({ position: vec(153, 198), seat: vec(3, -2) });
    expect(fitToLayout(b, ZONE, shiftedPerches)).toBe(true);
    expect(b.perch.id).toBe("a");
    expect(b.position).toEqual(vec(193, 208));

    const lowerZone: Zone = { ...ZONE, y0: 320 };
    expect(fitToLayout(b, lowerZone, PERCHES)).toBe(true);
    expect(b.perch.id).toBe("b");
    expect(b.position).toEqual(vec(120, 420));

    const emptyZone: Zone = { x0: 0, x1: 40, y0: 0, y1: 40 };
    expect(fitToLayout(b, emptyZone, PERCHES)).toBe(false);
    expect(b.perch.id).toBe("b");
  });
});
