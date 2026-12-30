import path from "node:path";
import { describe, expect, it } from "vitest";

import { createTempDirSync } from "../test-utils/temp-dir.js";
import {
  resolveTerminalWorkerSocketPath,
  TerminalWorkerSocketPathError,
  terminalWorkerSocketId,
} from "./terminal-worker-socket-path.js";

function longHome(root: string): string {
  return path.join(root, `worktree-${"ñandú-".repeat(8)}`, "paseo-home");
}

describe("terminal worker socket path upstream boundaries", () => {
  it("uses the Windows named-pipe form and isolates both home and record identity", () => {
    const first = resolveTerminalWorkerSocketPath({
      paseoHome: "C:\\Users\\test\\.paseo",
      workerPid: 42,
      recordId: "record-a",
      platform: "win32",
    });
    const second = resolveTerminalWorkerSocketPath({
      paseoHome: "C:\\Users\\test\\.paseo",
      workerPid: 42,
      recordId: "record-b",
      platform: "win32",
    });
    const otherHome = resolveTerminalWorkerSocketPath({
      paseoHome: "C:\\Users\\other\\.paseo",
      workerPid: 42,
      recordId: "record-a",
      platform: "win32",
    });

    expect(first).toMatch(/^\\\\\.\\pipe\\paseo-tw-[0-9a-f]{16}-42-record-a$/);
    expect(second).not.toBe(first);
    expect(otherHome).not.toBe(first);
    expect(terminalWorkerSocketId("/home/a", 42)).not.toBe(terminalWorkerSocketId("/home/b", 42));
  });

  it("falls back to a short owner-only temp root and measures UTF-8 bytes", () => {
    const root = createTempDirSync("terminal-socket-path-upstream-");
    const home = longHome(root);
    const socketPath = resolveTerminalWorkerSocketPath({
      paseoHome: home,
      workerPid: 77,
      recordId: "record-utf8",
      platform: "darwin",
      tmpDir: path.join(root, `tmp-${"ñ".repeat(20)}`),
    });

    expect(path.dirname(socketPath)).toBe(`/tmp/paseo-${process.getuid?.() ?? 0}`);
    expect(Buffer.byteLength(socketPath, "utf8")).toBeLessThanOrEqual(103);
  });

  it("rejects a candidate set that cannot fit instead of returning an overlong path", () => {
    const root = createTempDirSync("terminal-socket-path-reject-");
    const home = longHome(path.join(root, "nested-long-root"));
    let caught: unknown;
    try {
      resolveTerminalWorkerSocketPath({
        paseoHome: home,
        workerPid: 88,
        recordId: "r".repeat(200),
        platform: "darwin",
        tmpDir: path.join(root, "tmp-long"),
        uid: 2_000_000_000,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TerminalWorkerSocketPathError);
    const failure = caught as TerminalWorkerSocketPathError;
    expect(failure.rejected.length).toBeGreaterThan(0);
    expect(
      failure.rejected.every(
        (candidate) => candidate.byteLength === Buffer.byteLength(candidate.path, "utf8"),
      ),
    ).toBe(true);
    expect(failure.message).toContain("No terminal worker socket path fits 103 bytes");
  });

  it("uses the Linux budget independently from Darwin when the same path is near the boundary", () => {
    const root = createTempDirSync("terminal-socket-path-linux-");
    const home = path.join(root, "h");
    const input = {
      paseoHome: home,
      workerPid: 9,
      recordId: "record",
      tmpDir: path.join(root, "tmp"),
    };
    const linux = resolveTerminalWorkerSocketPath({ ...input, platform: "linux" });
    const darwin = resolveTerminalWorkerSocketPath({ ...input, platform: "darwin" });

    expect(Buffer.byteLength(linux, "utf8")).toBeLessThanOrEqual(107);
    expect(Buffer.byteLength(darwin, "utf8")).toBeLessThanOrEqual(103);
    expect(linux).toContain("terminal-worker");
    expect(darwin).toContain("terminal-worker");
  });
});
