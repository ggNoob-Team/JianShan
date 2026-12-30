import { describe, expect, it } from "vitest";
import { MuseError } from "./errors.js";
import { serveArgs } from "./options.js";

describe("Muse serve options", () => {
  it("uses the safe default sandbox and trusts the workspace", () => {
    expect(serveArgs(undefined)).toEqual([
      "--sandbox-network",
      "proxy-only",
      "--disable-sandbox",
      "--trust-workspace",
    ]);
  });

  it("emits only the requested sandbox and trust flags", () => {
    expect(
      serveArgs({ sandbox: { enabled: true, network: "restricted" }, trustWorkspace: false }),
    ).toEqual(["--sandbox-network", "restricted"]);
    expect(serveArgs({ sandbox: { enabled: true, network: "enabled" } })).toEqual([
      "--sandbox-network",
      "enabled",
      "--trust-workspace",
    ]);
  });

  it("reports invalid provider options as a typed Muse error", () => {
    expect(() => serveArgs({ sandbox: { network: "invalid" } })).toThrow(MuseError);
    try {
      serveArgs({ unknown: true });
    } catch (error) {
      expect(error).toMatchObject({ kind: "invalidProviderOptions" });
    }
  });
});
