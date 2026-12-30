import { describe, expect, it } from "vitest";
import { createNativeTerminalOutputDrain } from "./headless-terminal-output-drain";

describe("native terminal output drain lifecycle", () => {
  it("chunks output across scheduled turns, reports parsing, and paints once per frame", async () => {
    const work: Array<() => void> = [];
    const frames: Array<() => void> = [];
    const writes: string[] = [];
    const samples: Array<{ parsedChars: number; queuedChars: number }> = [];
    let paints = 0;
    const drain = createNativeTerminalOutputDrain({
      write: async (chunk) => {
        writes.push(chunk);
      },
      restoreSize: () => undefined,
      reset: () => undefined,
      getViewportState: () => ({
        firstRow: 0,
        oldestRow: 0,
        newestRow: 0,
        rows: 1,
        cols: 4,
        grid: [[{ char: "x", width: 1 }]],
        cursor: { row: 0, col: 1 },
        scrollback: [],
      }),
      onPaint: () => {
        paints += 1;
      },
      onParse: ({ parsedChars, queuedChars }) => samples.push({ parsedChars, queuedChars }),
      scheduleWork: (callback) => work.push(callback),
      scheduleFrame: (callback) => {
        frames.push(callback);
        return frames.length;
      },
      cancelFrame: () => undefined,
      chunkChars: 2,
      chunksPerTurn: 1,
    });

    drain.enqueueText("abcdef");
    expect(drain.getQueuedChars()).toBe(6);
    const flushed = drain.flush();
    while (work.length > 0) {
      work.shift()?.();
      await Promise.resolve();
      if (frames.length > 0) frames.shift()?.();
    }
    await flushed;
    expect(writes).toEqual(["ab", "cd", "ef"]);
    expect(samples).toEqual([
      { parsedChars: 2, queuedChars: 4 },
      { parsedChars: 2, queuedChars: 2 },
      { parsedChars: 2, queuedChars: 0 },
    ]);
    expect(paints).toBe(3);
    expect(drain.getQueuedChars()).toBe(0);
  });

  it("replaces queued text with a snapshot restore and resets before the replacement", async () => {
    const work: Array<() => void> = [];
    const writes: string[] = [];
    let resets = 0;
    const drain = createNativeTerminalOutputDrain({
      write: async (chunk) => {
        writes.push(chunk);
      },
      restoreSize: () => undefined,
      reset: () => {
        resets += 1;
      },
      getViewportState: () => null,
      onPaint: () => undefined,
      scheduleWork: (callback) => work.push(callback),
      scheduleFrame: (callback) => {
        callback();
        return 1;
      },
      cancelFrame: () => undefined,
      chunkChars: 100,
    });

    drain.enqueueText("old output");
    drain.replay({ type: "begin", rows: 1, cols: 10 });
    drain.replay({ type: "data", data: new TextEncoder().encode("replacement") });
    drain.replay({ type: "end" });
    const flushed = drain.flush();
    work.shift()?.();
    await Promise.resolve();
    await flushed;
    expect(resets).toBe(1);
    expect(writes).toEqual(["replacement"]);
  });

  it("resolves pending flushes during dispose and ignores later enqueue calls", async () => {
    const work: Array<() => void> = [];
    const writes: string[] = [];
    const drain = createNativeTerminalOutputDrain({
      write: async (chunk) => {
        writes.push(chunk);
      },
      restoreSize: () => undefined,
      reset: () => undefined,
      getViewportState: () => null,
      onPaint: () => undefined,
      scheduleWork: (callback) => work.push(callback),
      scheduleFrame: () => 1,
      cancelFrame: () => undefined,
    });

    drain.enqueueText("pending");
    const flushed = drain.flush();
    drain.dispose();
    await flushed;
    drain.enqueueText("ignored");
    work.shift()?.();
    expect(writes).toEqual([]);
    expect(drain.getQueuedChars()).toBe(0);
  });
});
