import { describe, expect, it } from "vitest";

import { CdpSessionQueue } from "./cdp-session-queue.js";

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("CDP session queue", () => {
  it("serializes overlapping commands in submission order", async () => {
    const queue = new CdpSessionQueue();
    const firstGate = deferred();
    const firstStarted = deferred();
    const events: string[] = [];

    const first = queue.run(async () => {
      events.push("first:start");
      firstStarted.resolve();
      await firstGate.promise;
      events.push("first:end");
      return "first-result";
    });
    const second = queue.run(async () => {
      events.push("second:start");
      return "second-result";
    });

    await firstStarted.promise;
    expect(events).toEqual(["first:start"]);
    firstGate.resolve();

    expect(await first).toBe("first-result");
    expect(await second).toBe("second-result");
    expect(events).toEqual(["first:start", "first:end", "second:start"]);
  });

  it("releases the next command when a queued command rejects", async () => {
    const queue = new CdpSessionQueue();
    const failure = new Error("CDP command failed");
    const first = queue.run(async () => {
      throw failure;
    });
    const second = queue.run(async () => "recovered");

    await expect(first).rejects.toBe(failure);
    await expect(second).resolves.toBe("recovered");
  });
});
