import { describe, expect, it } from "vitest";
import type { ProviderLaunch } from "@getpaseo/plugin/server/provider";
import { MuseError, actionableError, classifyExit } from "./errors.js";

const launch: ProviderLaunch = { command: "muse", args: [], env: { HOME: "/home/test" } };

describe("Muse error normalization", () => {
  it.each([
    [0, null, "cleanExit"],
    [2, null, "usage"],
    [3, null, "credentials"],
    [4, null, "leaseHeld"],
    [5, null, "surfaceOff"],
    [99, null, "crash"],
    [null, "SIGTERM", "crash"],
  ])("classifies exit %j", (code, signal, kind) => {
    const error = classifyExit(code, signal, "stderr");
    expect(error).toBeInstanceOf(MuseError);
    expect(error.kind).toBe(kind);
    expect(error.message).toContain("stderr");
  });

  it("maps authentication and missing-session failures to actionable guidance", () => {
    expect(actionableError(new MuseError("authRequired", "no credentials"), launch)).toEqual({
      code: "authRequired",
      message: "Run `muse login` or set META_API_KEY.",
    });
    expect(actionableError(new MuseError("sessionNotFound", "gone"), launch)).toEqual({
      code: "sessionNotFound",
      message: "This Muse session no longer exists. Create a new agent.",
    });
  });

  it("normalizes profile, unsafe-path, and compaction failures with host-specific details", () => {
    expect(
      actionableError(new MuseError("internal", "automated reviewer is unavailable"), launch)
        .message,
    ).toContain("/home/test/.config/muse/settings.json");
    expect(actionableError(new MuseError("internal", "UnsafePath"), launch).message).toContain(
      "/home/test/.local/share/muse",
    );
    expect(
      actionableError(
        new MuseError("internal", "context limit", undefined, "compaction_unavailable"),
        launch,
      ),
    ).toMatchObject({ code: "internal", diagnostic: "context limit" });
  });

  it("preserves generic errors and non-Error failures as provider errors", () => {
    expect(actionableError(new MuseError("custom", "details", "diagnostic"), launch)).toEqual({
      code: "custom",
      message: "details",
      diagnostic: "diagnostic",
    });
    expect(actionableError(new Error("ordinary"), launch)).toEqual({
      code: "muse",
      message: "ordinary",
    });
    expect(actionableError("failed", launch)).toEqual({ code: "muse", message: "failed" });
  });
});
