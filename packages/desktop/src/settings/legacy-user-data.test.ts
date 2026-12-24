import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveLegacyUserDataPath } from "./legacy-user-data.js";

describe("legacy desktop user data", () => {
  it("keeps using the Paseo profile after the QianDaoLake rename", () => {
    const legacyPath = path.join("/app-data", "Paseo");
    expect(
      resolveLegacyUserDataPath({
        appDataPath: "/app-data",
        currentName: "QianDaoLake",
        pathExists: () => true,
      }),
    ).toBe(legacyPath);
  });

  it("keeps a JianShan-only profile", () => {
    const legacyPath = path.join("/app-data", "JianShan");
    expect(
      resolveLegacyUserDataPath({
        appDataPath: "/app-data",
        currentName: "QianDaoLake",
        pathExists: (candidate) => candidate === legacyPath,
      }),
    ).toBe(legacyPath);
  });

  it("uses the normal profile for a fresh QianDaoLake install", () => {
    expect(
      resolveLegacyUserDataPath({
        appDataPath: "/app-data",
        currentName: "QianDaoLake",
        pathExists: () => false,
      }),
    ).toBeNull();
  });

  it("does nothing when the application name did not change", () => {
    expect(
      resolveLegacyUserDataPath({
        appDataPath: "/app-data",
        currentName: "Paseo",
        pathExists: () => true,
      }),
    ).toBeNull();
  });
});
