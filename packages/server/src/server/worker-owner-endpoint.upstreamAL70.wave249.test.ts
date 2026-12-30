import { readFile, writeFile } from "node:fs/promises";
import { expect, test, vi } from "vitest";

import { createTempDir } from "../test-utils/temp-dir.js";

const bootId = vi.hoisted(() => vi.fn<() => string | undefined>());
const running = vi.hoisted(() => vi.fn<(record: unknown) => boolean>());
const writePrivate = vi.hoisted(() => vi.fn());

vi.mock("./pid-lock.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./pid-lock.js")>()),
  currentBootId: bootId,
  isStampedProcessRunning: running,
}));
vi.mock("./private-files.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./private-files.js")>()),
  writePrivateFileAtomic: writePrivate,
}));

const { publishWorkerOwnerEndpoint, withWorkerOwnerEndpoint } =
  await import("./worker-owner-endpoint.js");

const lock = {
  pid: process.pid,
  startedAt: "2026-12-30T00:00:00.000Z",
  hostname: "test-host",
  uid: 1000,
  listen: "127.0.0.1:6767",
  serverId: "server-a",
} as const;

async function writeRecord(home: string, record: Record<string, unknown>): Promise<void> {
  await writeFile(`${home}/worker-owner-endpoint.json`, JSON.stringify(record));
}

test("publishes a valid owner endpoint and merges it only into a matching running supervisor", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-30T01:00:00.000Z"));
  bootId.mockReturnValue("boot-a");
  running.mockReturnValue(true);
  writePrivate.mockImplementation(async (file: string, content: string) =>
    writeFile(file, content),
  );
  const home = await createTempDir("paseo-worker-owner-");
  try {
    const withdraw = await publishWorkerOwnerEndpoint(home, {
      ownerEndpoint: "/tmp/owner.sock",
      serverId: "server-a",
      supervisorPid: process.pid,
    });
    const stored = JSON.parse(await readFile(`${home}/worker-owner-endpoint.json`, "utf8"));
    expect(stored).toMatchObject({
      pid: process.pid,
      supervisorPid: process.pid,
      serverId: "server-a",
      ownerEndpoint: "/tmp/owner.sock",
      startedAt: "2026-12-30T01:00:00.000Z",
      bootId: "boot-a",
    });
    await expect(withWorkerOwnerEndpoint(home, lock)).resolves.toMatchObject({
      ownerEndpoint: "/tmp/owner.sock",
    });
    await withdraw();
    await expect(readFile(`${home}/worker-owner-endpoint.json`, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    vi.useRealTimers();
  }
});

test("an old worker withdrawal never removes a newer generation's record", async () => {
  vi.useFakeTimers();
  bootId.mockReturnValue("boot-a");
  writePrivate.mockImplementation(async (file: string, content: string) =>
    writeFile(file, content),
  );
  const home = await createTempDir("paseo-worker-owner-generations-");
  try {
    vi.setSystemTime(new Date("2026-12-30T01:00:00.000Z"));
    const oldWithdraw = await publishWorkerOwnerEndpoint(home, {
      ownerEndpoint: "/tmp/old.sock",
      serverId: "server-a",
      supervisorPid: process.pid,
    });
    vi.setSystemTime(new Date("2026-12-30T01:00:01.000Z"));
    const newWithdraw = await publishWorkerOwnerEndpoint(home, {
      ownerEndpoint: "/tmp/new.sock",
      serverId: "server-a",
      supervisorPid: process.pid,
    });
    await oldWithdraw();
    await expect(withWorkerOwnerEndpoint(home, lock)).resolves.toMatchObject({
      ownerEndpoint: "/tmp/new.sock",
    });
    await newWithdraw();
    await expect(readFile(`${home}/worker-owner-endpoint.json`, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    vi.useRealTimers();
  }
});

test("ignores malformed, mismatched, and stale records without touching the supervisor lock", async () => {
  const home = await createTempDir("paseo-worker-owner-stale-");
  try {
    running.mockReturnValue(false);
    await writeFile(`${home}/worker-owner-endpoint.json`, "not-json");
    await expect(withWorkerOwnerEndpoint(home, lock)).resolves.toEqual(lock);
    await writeRecord(home, {
      pid: process.pid,
      supervisorPid: process.pid,
      serverId: "server-b",
      ownerEndpoint: "/tmp/wrong-server.sock",
      startedAt: "2026-12-30T01:00:00.000Z",
    });
    await expect(withWorkerOwnerEndpoint(home, lock)).resolves.toEqual(lock);
    running.mockReturnValue(true);
    await writeRecord(home, {
      pid: process.pid,
      supervisorPid: process.pid + 1,
      serverId: "server-a",
      ownerEndpoint: "/tmp/wrong-supervisor.sock",
      startedAt: "2026-12-30T01:00:00.000Z",
    });
    await expect(withWorkerOwnerEndpoint(home, lock)).resolves.toEqual(lock);
  } finally {
    vi.useRealTimers();
  }
});

test("retries after an atomic write failure and preserves the real cleanup closure", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-30T02:00:00.000Z"));
  bootId.mockReturnValue(undefined);
  const home = await createTempDir("paseo-worker-owner-write-");
  const originalWrite = async (file: string, content: string) => writeFile(file, content);
  writePrivate.mockClear();
  writePrivate.mockRejectedValueOnce(new Error("disk busy")).mockImplementation(originalWrite);
  try {
    await expect(
      publishWorkerOwnerEndpoint(home, {
        ownerEndpoint: "/tmp/retry.sock",
        serverId: "server-a",
        supervisorPid: process.pid,
      }),
    ).rejects.toThrow("disk busy");
    const withdraw = await publishWorkerOwnerEndpoint(home, {
      ownerEndpoint: "/tmp/retry.sock",
      serverId: "server-a",
      supervisorPid: process.pid,
    });
    expect(writePrivate).toHaveBeenCalledTimes(2);
    await withdraw();
    await expect(readFile(`${home}/worker-owner-endpoint.json`, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    vi.useRealTimers();
  }
});
