import { describe, expect, it } from "vitest";
import { HostChannelFlowControl, HostChannelOutputLimitError } from "./flow-control.js";

function deferred<T>(): {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: Error): void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

describe("HostChannelFlowControl Wave264", () => {
  it("rejects a payload beyond the bounded output queue without invoking the sink", async () => {
    let reserved = 0;
    let writes = 0;
    const flow = new HostChannelFlowControl((bytes) => {
      reserved += bytes;
      return () => {
        reserved -= bytes;
      };
    });

    await expect(
      flow.send(32 * 1024 * 1024 + 1, async () => {
        writes += 1;
      }),
    ).rejects.toBeInstanceOf(HostChannelOutputLimitError);
    expect(writes).toBe(0);
    expect(reserved).toBe(0);
  });

  it("waits for both the receiver write and matching acknowledgement, then recovers for the next frame", async () => {
    const releases: number[] = [];
    const flow = new HostChannelFlowControl((bytes) => {
      releases.push(bytes);
      return () => releases.push(-bytes);
    });
    const write = deferred<void>();
    const first = flow.send(7, () => write.promise);

    await Promise.resolve();
    expect(releases).toEqual([7]);
    let settled = false;
    void first.then(() => {
      settled = true;
      return undefined;
    });
    flow.acknowledge(1);
    await Promise.resolve();
    expect(settled).toBe(false);

    write.resolve();
    await expect(first).resolves.toBeUndefined();
    expect(settled).toBe(true);
    expect(releases).toEqual([7, -7]);

    const secondWrite = deferred<void>();
    const second = flow.send(3, () => secondWrite.promise);
    await Promise.resolve();
    flow.acknowledge(2);
    secondWrite.resolve();
    await expect(second).resolves.toBeUndefined();
    expect(releases).toEqual([7, -7, 3, -3]);
  });

  it("releases reserved bytes when the receiver write fails and remains usable afterward", async () => {
    let reserved = 0;
    const flow = new HostChannelFlowControl((bytes) => {
      reserved += bytes;
      return () => {
        reserved -= bytes;
      };
    });

    const failed = flow.send(11, async () => {
      throw new Error("synthetic receiver failure");
    });
    flow.acknowledge(1);
    await expect(failed).rejects.toThrow("synthetic receiver failure");
    expect(reserved).toBe(0);

    const recoveredWrite = deferred<void>();
    const recovered = flow.send(5, () => recoveredWrite.promise);
    flow.acknowledge(2);
    recoveredWrite.resolve();
    await expect(recovered).resolves.toBeUndefined();
    expect(reserved).toBe(0);
  });

  it("rejects all pending sends on close and rejects future sends with the exact public error", async () => {
    const flow = new HostChannelFlowControl(() => () => undefined);
    const write = deferred<void>();
    const pending = flow.send(4, () => write.promise);
    await Promise.resolve();
    flow.close();

    await expect(pending).rejects.toThrow("Host channel closed");
    await expect(flow.send(1, async () => undefined)).rejects.toThrow("Host channel closed");
    write.resolve();
  });
});
