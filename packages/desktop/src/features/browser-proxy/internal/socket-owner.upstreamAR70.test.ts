import { describe, expect, it, vi } from "vitest";
import {
  createOsSocketOwnerVerifier,
  findDarwinLoopbackSocketUid,
  findLinuxLoopbackSocketUid,
  parseWindowsLoopbackSocketOwner,
} from "./socket-owner.js";

const linuxHeader =
  "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode";
const linuxSocket = (local: string, remote: string, uid: number): string =>
  `   1: ${local} ${remote} 01 00000000:00000000 00:00000000 00000000  ${uid}        0 12345`;

interface MemoryWindowsWorker {
  readonly lookups: Array<{ clientPort: number; serverPort: number }>;
  readonly disposed: boolean;
  lookup(input: { clientPort: number; serverPort: number }): Promise<boolean>;
  dispose(): void;
}

function createMemoryWindowsWorker(results: boolean[]): MemoryWindowsWorker {
  let disposed = false;
  const lookups: Array<{ clientPort: number; serverPort: number }> = [];
  return {
    lookups,
    get disposed() {
      return disposed;
    },
    async lookup(input) {
      lookups.push(input);
      return !disposed && (results.shift() ?? false);
    },
    dispose() {
      disposed = true;
    },
  };
}

describe("socket owner verifier upstream OS decisions", () => {
  it("matches Linux IPv4 first and falls back to IPv6 only when the IPv4 state is uncertain", async () => {
    const tcp = [
      linuxHeader,
      linuxSocket("0100007F:C350", "0100007F:1F90", 1000),
      linuxSocket("0100007F:C351", "0100007F:1F90", 2000),
    ].join("\n");
    const tcp6 = [
      linuxHeader,
      linuxSocket(
        "0000000000000000FFFF00000100007F:C352",
        "0000000000000000FFFF00000100007F:1F90",
        1000,
      ),
    ].join("\n");
    const paths: string[] = [];
    const verify = createOsSocketOwnerVerifier({
      platform: "linux",
      getCurrentUid: () => 1000,
      readFile: async (filePath) => {
        paths.push(filePath);
        return filePath.endsWith("tcp6") ? tcp6 : tcp;
      },
    });

    await expect(verify({ clientPort: 50000, serverPort: 8080 })).resolves.toBe(true);
    await expect(verify({ clientPort: 50001, serverPort: 8080 })).resolves.toBe(false);
    await expect(verify({ clientPort: 50002, serverPort: 8080 })).resolves.toBe(true);

    expect(paths).toEqual(["/proc/net/tcp", "/proc/net/tcp", "/proc/net/tcp", "/proc/net/tcp6"]);
    expect(findLinuxLoopbackSocketUid(tcp, 0, 8080)).toBeNull();
    expect(findLinuxLoopbackSocketUid(tcp, 50000, 65536)).toBeNull();
  });

  it("fails closed for Linux identity uncertainty and retries after a transient proc read failure", async () => {
    const matchingTcp = [linuxHeader, linuxSocket("0100007F:C350", "0100007F:1F90", 1000)].join(
      "\n",
    );
    let reads = 0;
    const verify = createOsSocketOwnerVerifier({
      platform: "linux",
      getCurrentUid: () => null,
      readFile: async () => matchingTcp,
    });
    await expect(verify({ clientPort: 50000, serverPort: 8080 })).resolves.toBe(false);

    const retryingVerify = createOsSocketOwnerVerifier({
      platform: "linux",
      getCurrentUid: () => 1000,
      readFile: async () => {
        reads += 1;
        if (reads === 1) throw new Error("EACCES");
        return matchingTcp;
      },
    });
    await expect(retryingVerify({ clientPort: 50000, serverPort: 8080 })).resolves.toBe(false);
    await expect(retryingVerify({ clientPort: 50000, serverPort: 8080 })).resolves.toBe(true);
    expect(reads).toBe(2);
  });

  it("matches Darwin records only within the owning process and retries a failed lsof lookup", async () => {
    const matchingOutput = [
      "p1234",
      "u501",
      "f12",
      "n127.0.0.1:50000->127.0.0.1:8080",
      "p9999",
      "u502",
      "n127.0.0.1:50000->127.0.0.1:8080",
    ].join("\n");
    expect(findDarwinLoopbackSocketUid(matchingOutput, 50000, 8080)).toBe(501);
    expect(
      findDarwinLoopbackSocketUid(
        ["p1234", "u501", "n127.0.0.1:50000->127.0.0.1:9090"].join("\n"),
        50000,
        8080,
      ),
    ).toBeNull();

    const execFile = vi
      .fn<
        (
          command: string,
          args: string[],
          options?: { timeout?: number; windowsHide?: boolean },
        ) => Promise<{ stdout: string }>
      >()
      .mockRejectedValueOnce(new Error("lsof unavailable"))
      .mockResolvedValueOnce({ stdout: matchingOutput });
    const verify = createOsSocketOwnerVerifier({
      platform: "darwin",
      getCurrentUid: () => 501,
      execFile,
    });

    await expect(verify({ clientPort: 50000, serverPort: 8080 })).resolves.toBe(false);
    await expect(verify({ clientPort: 50000, serverPort: 8080 })).resolves.toBe(true);
    expect(execFile).toHaveBeenCalledTimes(2);
    expect(execFile).toHaveBeenLastCalledWith(
      "/usr/sbin/lsof",
      ["-nP", "-F", "pun", "-iTCP@127.0.0.1:50000"],
      { timeout: 3_000 },
    );
  });

  it("uses a memory Windows owner worker, fails closed on unknown ownership, and recreates it after disposal", async () => {
    const workers: MemoryWindowsWorker[] = [];
    const verify = createOsSocketOwnerVerifier({
      platform: "win32",
      createWindowsWorker: () => {
        const worker = createMemoryWindowsWorker([true, false]);
        workers.push(worker);
        return worker;
      },
    });

    await expect(verify({ clientPort: 50000, serverPort: 8080 })).resolves.toBe(true);
    await expect(verify({ clientPort: 50001, serverPort: 8080 })).resolves.toBe(false);
    await expect(verify({ clientPort: 0, serverPort: 8080 })).resolves.toBe(false);
    expect(workers).toHaveLength(1);
    expect(workers[0]?.lookups).toEqual([
      { clientPort: 50000, serverPort: 8080 },
      { clientPort: 50001, serverPort: 8080 },
    ]);

    verify.dispose?.();
    expect(workers[0]?.disposed).toBe(true);
    await expect(verify({ clientPort: 50000, serverPort: 8080 })).resolves.toBe(true);
    expect(workers).toHaveLength(2);
    expect(parseWindowsLoopbackSocketOwner(" S-1-5-21-100-200-300-1001 \n")).toBe(
      "S-1-5-21-100-200-300-1001",
    );
    expect(parseWindowsLoopbackSocketOwner("not-a-sid")).toBeNull();
  });
});
