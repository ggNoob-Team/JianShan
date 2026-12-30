import { describe, expect, it } from "vitest";
import { getRawFileIconSvg } from "./material-file-icons";

describe("material file icon lookup", () => {
  it("matches extensions case-insensitively", () => {
    expect(getRawFileIconSvg("src/App.TSX")).toContain("<svg");
    expect(getRawFileIconSvg("src/App.TSX")).toBe(getRawFileIconSvg("src/App.tsx"));
  });

  it("falls back for extensionless and unknown files", () => {
    expect(getRawFileIconSvg("README")).toBe(getRawFileIconSvg("unknown.paseo"));
  });

  it("does not confuse a dotted directory with a file extension", () => {
    expect(getRawFileIconSvg("folder.name/README")).toBe(getRawFileIconSvg("README"));
  });
});
