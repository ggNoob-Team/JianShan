import { describe, expect, it } from "vitest";
import {
  buildDaemonUpdateDiagnostics,
  buildMacAppleSiliconDownloadUrl,
  formatVersionWithPrefix,
  isVersionMismatch,
  normalizeVersionForComparison,
  parseDesktopRuntimeInfo,
  parseLocalDaemonVersionResult,
} from "./desktop-updates";

describe("desktop update boundary normalization", () => {
  it("normalizes optional versions while preserving meaningful text", () => {
    expect(normalizeVersionForComparison("  V1.2.3  ")).toBe("1.2.3");
    expect(normalizeVersionForComparison("  ")).toBeNull();
    expect(normalizeVersionForComparison(undefined)).toBeNull();
    expect(formatVersionWithPrefix(" 1.2.3 ")).toBe("v1.2.3");
    expect(formatVersionWithPrefix("v2.0.0")).toBe("v2.0.0");
    expect(formatVersionWithPrefix(null)).toBe("—");
  });

  it("compares versions without treating a leading v or whitespace as a mismatch", () => {
    expect(isVersionMismatch(" v1.2.3 ", "1.2.3")).toBe(false);
    expect(isVersionMismatch("1.2.3", "v1.2.4")).toBe(true);
    expect(isVersionMismatch(null, "1.2.3")).toBe(false);
  });

  it("builds the Apple Silicon release URL only for a usable version", () => {
    expect(buildMacAppleSiliconDownloadUrl("v1.2.3")).toBe(
      "https://github.com/ggNoob-Team/JianShan/releases/download/v1.2.3/Paseo-1.2.3-arm64.dmg",
    );
    expect(buildMacAppleSiliconDownloadUrl(" ")).toBeNull();
  });

  it("parses daemon version responses and turns malformed responses into an actionable error", () => {
    expect(parseLocalDaemonVersionResult({ version: " 1.2.3 ", error: " " })).toEqual({
      version: "1.2.3",
      error: null,
    });
    expect(parseLocalDaemonVersionResult({ version: 42, error: "broken" })).toEqual({
      version: null,
      error: "broken",
    });
    expect(parseLocalDaemonVersionResult(null)).toEqual({
      version: null,
      error: "Unexpected response from version check.",
    });
  });

  it("parses runtime info with strict translation semantics", () => {
    expect(
      parseDesktopRuntimeInfo({ appVersion: " 1.2.3 ", runningUnderARM64Translation: true }),
    ).toEqual({ appVersion: "1.2.3", runningUnderARM64Translation: true });
    expect(parseDesktopRuntimeInfo({ appVersion: 12, runningUnderARM64Translation: 1 })).toEqual({
      appVersion: null,
      runningUnderARM64Translation: false,
    });
    expect(parseDesktopRuntimeInfo(undefined)).toEqual({
      appVersion: null,
      runningUnderARM64Translation: false,
    });
  });

  it("renders daemon update diagnostics with placeholders for empty streams", () => {
    expect(
      buildDaemonUpdateDiagnostics({ exitCode: 1, stdout: "", stderr: "permission denied" }),
    ).toBe("Exit code: 1\n\nSTDOUT:\n(empty)\n\nSTDERR:\npermission denied");
    expect(buildDaemonUpdateDiagnostics({ exitCode: 0, stdout: "updated", stderr: "" })).toBe(
      "Exit code: 0\n\nSTDOUT:\nupdated\n\nSTDERR:\n(empty)",
    );
  });
});
