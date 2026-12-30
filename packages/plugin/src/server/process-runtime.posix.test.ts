import { once } from "node:events";
import { spawn } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { terminateProcess } from "./process.js";

const children: ReturnType<typeof spawn>[] = [];

afterEach(() => {
  for (const child of children.splice(0)) {
    if (!child.killed) child.kill("SIGKILL");
  }
});

describe("terminateProcess on POSIX", () => {
  it("terminates a running child with the requested signal", async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
    });
    children.push(child);
    await once(child, "spawn");

    const exited = once(child, "exit");
    await terminateProcess(child, "SIGTERM");
    const [code, signal] = await exited;

    expect(code).toBeNull();
    expect(signal).toBe("SIGTERM");
  });
});
