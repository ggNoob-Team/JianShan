import { PassThrough } from "node:stream";
import { EventEmitter } from "node:events";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

class MemoryChildProcess extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  killed = false;
  exitCode: number | null = null;

  kill(): boolean {
    this.killed = true;
    this.exitCode = 0;
    this.emit("exit");
    return true;
  }
}

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
}));

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawn: mocks.spawn,
}));

function createMemoryChildProcess(): MemoryChildProcess {
  return new MemoryChildProcess();
}

let createOsSocketOwnerVerifier: typeof import("./socket-owner.js").createOsSocketOwnerVerifier;

beforeAll(async () => {
  ({ createOsSocketOwnerVerifier } = await import("./socket-owner.js"));
});

beforeEach(() => {
  mocks.spawn.mockReset();
});

describe("socket owner persistent lifecycle upstream AV70", () => {
  it("serializes in-memory Windows lookups and preserves ownership results", async () => {
    const child = createMemoryChildProcess();
    const writes: string[] = [];
    child.stdin.on("data", (chunk: Buffer | string) => writes.push(chunk.toString()));
    mocks.spawn.mockReturnValue(child);
    const verify = createOsSocketOwnerVerifier({ platform: "win32" });

    const first = verify({ clientPort: 50000, serverPort: 8080 });
    const second = verify({ clientPort: 50001, serverPort: 8080 });
    expect(mocks.spawn).toHaveBeenCalledTimes(1);
    expect(writes).toEqual(["50000 8080\n"]);

    child.stdout.push("1\n");
    await expect(first).resolves.toBe(true);
    await Promise.resolve();
    expect(writes).toEqual(["50000 8080\n", "50001 8080\n"]);

    child.stdout.push("0\n");
    await expect(second).resolves.toBe(false);
    expect(mocks.spawn).toHaveBeenCalledTimes(1);
    verify.dispose?.();
  });

  it("fails and clears an active lookup when the worker exits, then recreates it for recovery", async () => {
    const firstChild = createMemoryChildProcess();
    const secondChild = createMemoryChildProcess();
    mocks.spawn.mockReturnValueOnce(firstChild).mockReturnValueOnce(secondChild);
    const verify = createOsSocketOwnerVerifier({ platform: "win32" });

    const stale = verify({ clientPort: 50000, serverPort: 8080 });
    firstChild.emit("exit");
    await expect(stale).resolves.toBe(false);
    expect(firstChild.killed).toBe(true);

    const recovered = verify({ clientPort: 50000, serverPort: 8080 });
    expect(mocks.spawn).toHaveBeenCalledTimes(2);
    secondChild.stdout.push("1\n");
    await expect(recovered).resolves.toBe(true);
    verify.dispose?.();
  });

  it("resolves active and queued ownership checks as false on stale disposal", async () => {
    const child = createMemoryChildProcess();
    const replacement = createMemoryChildProcess();
    mocks.spawn.mockReturnValueOnce(child).mockReturnValueOnce(replacement);
    const verify = createOsSocketOwnerVerifier({ platform: "win32" });

    const active = verify({ clientPort: 50000, serverPort: 8080 });
    const queued = verify({ clientPort: 50001, serverPort: 8080 });
    verify.dispose?.();

    await expect(active).resolves.toBe(false);
    await expect(queued).resolves.toBe(false);
    expect(child.killed).toBe(true);
    expect(mocks.spawn).toHaveBeenCalledTimes(1);

    const afterDispose = verify({ clientPort: 50002, serverPort: 8080 });
    replacement.stdout.push("1\n");
    await expect(afterDispose).resolves.toBe(true);
  });

  it("times out a stale in-memory lookup, kills the worker, and starts the queued request", async () => {
    vi.useFakeTimers();
    try {
      const firstChild = createMemoryChildProcess();
      const secondChild = createMemoryChildProcess();
      mocks.spawn.mockReturnValueOnce(firstChild).mockReturnValueOnce(secondChild);
      const verify = createOsSocketOwnerVerifier({ platform: "win32" });

      const stale = verify({ clientPort: 50000, serverPort: 8080 });
      const queued = verify({ clientPort: 50001, serverPort: 8080 });
      await vi.advanceTimersByTimeAsync(3_000);
      await expect(stale).resolves.toBe(false);
      expect(firstChild.killed).toBe(true);
      expect(mocks.spawn).toHaveBeenCalledTimes(2);

      secondChild.stdout.push("1\n");
      await expect(queued).resolves.toBe(true);
      verify.dispose?.();
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails closed on a worker write error and permits a fresh ownership lookup", async () => {
    const brokenChild = createMemoryChildProcess();
    const healthyChild = createMemoryChildProcess();
    const write = vi.spyOn(brokenChild.stdin, "write").mockImplementation(() => {
      throw new Error("stale stdin");
    });
    mocks.spawn.mockReturnValueOnce(brokenChild).mockReturnValueOnce(healthyChild);
    const verify = createOsSocketOwnerVerifier({ platform: "win32" });

    const failed = verify({ clientPort: 50000, serverPort: 8080 });
    await expect(failed).resolves.toBe(false);
    expect(brokenChild.killed).toBe(true);

    write.mockRestore();
    const recovered = verify({ clientPort: 50000, serverPort: 8080 });
    healthyChild.stdout.push("1\n");
    await expect(recovered).resolves.toBe(true);
    verify.dispose?.();
  });
});
