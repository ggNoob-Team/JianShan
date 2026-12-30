import { describe, expect, it } from "vitest";
import type { TerminalDataInput } from "../../utils/terminal-keys";
import type { TerminalScrollMode } from "./terminal-screen-model";
import type { TerminalBufferCoordinate, TerminalSelectionRange } from "./terminal-selection";
import {
  createTerminalSelectionController,
  terminalSelectionHandles,
} from "./terminal-selection-controller";

interface Geometry {
  range: TerminalSelectionRange | null;
  viewport: { firstRow: number; rows: number; cols: number };
  metrics: { cellWidth: number; cellHeight: number };
}

interface MemoryState {
  geometry: Geometry | null;
  events: string[];
  coordinates: TerminalBufferCoordinate[];
  timers: Map<number, () => void>;
  cancelledTimers: number[];
  nextTimer: number;
  wheelInputs: TerminalDataInput[];
}

interface MemoryPort extends MemoryState {
  setScrollMode(mode: TerminalScrollMode): void;
  controller: ReturnType<typeof createTerminalSelectionController>;
}

function createMemoryPort(geometry: Geometry | null): MemoryPort {
  let scrollMode: TerminalScrollMode = "following";
  const state: MemoryState = {
    geometry,
    events: [],
    coordinates: [],
    timers: new Map<number, () => void>(),
    cancelledTimers: [],
    nextTimer: 1,
    wheelInputs: [],
  };

  const controller = createTerminalSelectionController({
    getWheelTarget: () => ({
      scrollMode,
      encodeWheel: ({ direction }) => (direction === "up" ? "U" : "D"),
      send: (input: TerminalDataInput) => state.wheelInputs.push(input),
    }),
    getGeometry: () => state.geometry,
    onBeginHandle: (endpoint, cols) => state.events.push(`begin:${endpoint}:${cols}`),
    onMoveHandle: (coordinate) => state.coordinates.push(coordinate),
    onLongPress: () => state.events.push("long"),
    onTap: () => state.events.push("tap"),
    onScroll: (direction, rows) => state.events.push(`scroll:${direction}:${rows}`),
    schedule: (callback) => {
      const timer = state.nextTimer++;
      state.timers.set(timer, callback);
      return timer;
    },
    cancel: (timer) => {
      state.cancelledTimers.push(timer);
      state.timers.delete(timer);
    },
  });
  return { ...state, setScrollMode: (mode) => (scrollMode = mode), controller };
}

function runTimer(port: MemoryPort, timer: number): void {
  const callback = port.timers.get(timer);
  if (!callback) {
    throw new Error(`Expected timer ${timer}`);
  }
  port.timers.delete(timer);
  callback();
}

function runOnlyTimer(port: MemoryPort): void {
  const timer = [...port.timers.keys()][0];
  if (timer === undefined) {
    throw new Error("Expected one pending timer");
  }
  runTimer(port, timer);
}

const geometry: Geometry = {
  range: { start: { row: 2, col: 2 }, end: { row: 2, col: 5 }, coordinateEpoch: 4 },
  viewport: { firstRow: 0, rows: 10, cols: 12 },
  metrics: { cellWidth: 10, cellHeight: 10 },
};

describe("terminal selection controller upstream AV70", () => {
  it("returns only visible handles and mirrors grip placement at the lower edge", () => {
    const handles = terminalSelectionHandles({
      ...geometry,
      range: { start: { row: -1, col: 2 }, end: { row: 9, col: 11 }, coordinateEpoch: 4 },
    });

    expect(handles).toEqual([
      {
        endpoint: "end",
        x: 120,
        y: 95,
        gripX: 111,
        gripY: 81,
        gripDirection: "left",
        gripAbove: true,
        stemTop: 90,
        stemHeight: 10,
      },
    ]);
  });

  it("uses an in-memory long-press timer to start a selection and releases it on cancel", () => {
    const port = createMemoryPort(null);

    port.controller.press({ x: 40, y: 40 });
    expect(port.events).toEqual([]);
    expect(port.timers.size).toBe(1);
    runOnlyTimer(port);
    expect(port.events).toEqual(["long"]);

    port.controller.cancel();
    expect(port.timers).toHaveLength(0);
    port.controller.move({ x: 60, y: 60 });
    port.controller.release();
    expect(port.events).toEqual(["long"]);
  });

  it("recognizes a tap only inside the movement tolerance and cancels the long press", () => {
    const port = createMemoryPort(geometry);

    port.controller.press({ x: 90, y: 80 });
    port.controller.move({ x: 95, y: 84 });
    port.controller.release();
    expect(port.events).toEqual(["tap"]);
    expect(port.cancelledTimers).toEqual([1]);

    port.controller.press({ x: 90, y: 80 });
    port.controller.move({ x: 99, y: 80 });
    port.controller.release();
    expect(port.events).toEqual(["tap"]);
    expect(port.cancelledTimers).toEqual([1, 2]);
  });

  it("preserves the grabbed offset while clamping a handle drag beyond every viewport edge", () => {
    const port = createMemoryPort(geometry);

    port.controller.press({ x: 11, y: 19 });
    expect(port.events).toEqual(["begin:start:12"]);
    port.controller.move({ x: -100, y: -100 });
    port.controller.release();

    expect(port.coordinates).toEqual([{ row: 0, col: 0 }]);
    expect(port.timers).toHaveLength(0);
  });

  it("moves a handle across the fixed endpoint using the next cell boundary", () => {
    const port = createMemoryPort(geometry);

    port.controller.press({ x: 69, y: 39 });
    expect(port.events).toEqual(["begin:end:12"]);
    port.controller.move({ x: 39, y: 34 });
    port.controller.release();

    expect(port.coordinates).toEqual([{ row: 2, col: 2 }]);
  });

  it("handles a wide-cell geometry without producing fractional columns", () => {
    const port = createMemoryPort({
      range: { start: { row: 1, col: 1 }, end: { row: 1, col: 3 }, coordinateEpoch: 8 },
      viewport: { firstRow: 1, rows: 4, cols: 8 },
      metrics: { cellWidth: 20, cellHeight: 16 },
    });

    port.controller.press({ x: 30, y: 24 });
    port.controller.move({ x: 70, y: 24 });
    port.controller.release();

    expect(port.events).toEqual(["begin:start:8"]);
    expect(port.coordinates).toEqual([{ row: 1, col: 3 }]);
    expect(
      port.coordinates.every(({ row, col }) => Number.isInteger(row) && Number.isInteger(col)),
    ).toBe(true);
  });

  it("keeps a long-press drag alive after the selection moves to an edge", () => {
    const port = createMemoryPort({
      range: null,
      viewport: { firstRow: 20, rows: 5, cols: 8 },
      metrics: { cellWidth: 10, cellHeight: 10 },
    });

    port.controller.press({ x: 30, y: 25 });
    runOnlyTimer(port);
    expect(port.events).toEqual(["long"]);
    port.controller.move({ x: 30, y: 1 });
    expect(port.coordinates).toEqual([{ row: 20, col: 3 }]);
    expect(port.timers.size).toBe(1);
    runOnlyTimer(port);
    expect(port.events).toEqual(["long", "scroll:up:1"]);
    expect(port.coordinates).toEqual([
      { row: 20, col: 3 },
      { row: 20, col: 3 },
    ]);
  });

  it("accumulates partial scroll rows and sends wheel input only when following", () => {
    const port = createMemoryPort({
      range: null,
      viewport: { firstRow: 0, rows: 10, cols: 10 },
      metrics: { cellWidth: 10, cellHeight: 10 },
    });

    port.controller.press({ x: 30, y: 40 });
    port.controller.move({ x: 30, y: 60 });
    port.controller.move({ x: 30, y: 71 });
    port.controller.release();

    expect(port.events).toEqual([]);
    expect(port.wheelInputs).toEqual([
      { data: "UU", source: "wheel" },
      { data: "U", source: "wheel" },
    ]);
  });

  it("switches to local scrolling when the target is already scrolled", () => {
    const port = createMemoryPort({
      range: null,
      viewport: { firstRow: 40, rows: 10, cols: 10 },
      metrics: { cellWidth: 10, cellHeight: 10 },
    });
    port.setScrollMode("scrolled");

    port.controller.press({ x: 30, y: 40 });
    port.controller.move({ x: 30, y: 60 });
    port.controller.move({ x: 30, y: 80 });
    port.controller.release();

    expect(port.events).toEqual(["scroll:up:2", "scroll:up:2"]);
    expect(port.wheelInputs).toEqual([]);
  });

  it("cancels an active handle drag, its edge timer, and all later movement", () => {
    const port = createMemoryPort(geometry);

    port.controller.press({ x: 11, y: 19 });
    port.controller.move({ x: 31, y: 19 });
    expect(port.timers.size).toBe(1);
    const scheduledTimer = [...port.timers.keys()][0];
    if (scheduledTimer === undefined) {
      throw new Error("Expected edge timer");
    }
    port.controller.cancel();
    expect(port.cancelledTimers).toEqual([scheduledTimer]);
    expect(port.timers).toHaveLength(0);

    port.controller.move({ x: 91, y: 91 });
    port.controller.release();
    expect(port.coordinates).toEqual([{ row: 2, col: 4 }]);
  });
});
