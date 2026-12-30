import { afterEach, describe, expect, it, vi } from "vitest";
import { onboardCommand, runOnboard } from "./onboard.js";

const exits: number[] = [];

afterEach(() => {
  exits.length = 0;
  vi.restoreAllMocks();
});

describe("onboard CLI failure boundaries", () => {
  it("rejects conflicting listen and port before selecting a home or starting anything", async () => {
    vi.spyOn(process, "exit").mockImplementation((code) => {
      exits.push(typeof code === "number" ? code : 0);
      throw new Error(`process exit ${String(code)}`);
    });

    await expect(
      runOnboard({
        daemonTarget: { kind: "instance", home: "/tmp/isolated-onboard" },
        listen: "127.0.0.1:6767",
        port: "6767",
        voice: "disable",
      }),
    ).rejects.toThrow("process exit 1");
    expect(exits).toEqual([1]);
  });

  it("keeps the real onboarding command's local-only option surface", () => {
    const command = onboardCommand();

    expect(command.name()).toBe("onboard");
    expect(command.options.map((option) => option.long)).toEqual(
      expect.arrayContaining(["--home", "--listen", "--port", "--relay", "--no-relay", "--voice"]),
    );
  });
});
