import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { PrivateHubCredentialStore } from "./credentials.js";
import { HubCommandError } from "./error.js";
import { resolveHubCredential, resolveHubOrigin } from "./authority.js";
import type { HubCredentialStore } from "./credentials.js";

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function emptyStore(): HubCredentialStore {
  return { active: () => null, get: () => null, save: () => undefined, logoutActive: () => null };
}

describe("Hub credentials and authority recovery", () => {
  it("rejects malformed and duplicate-origin credential files with actionable errors", () => {
    const malformedHome = mkdtempSync(path.join(tmpdir(), "paseo-hub-credentials-wave210-"));
    homes.push(malformedHome);
    writeFileSync(path.join(malformedHome, "hub-credentials.json"), "{broken");
    expect(() =>
      new PrivateHubCredentialStore({ PASEO_HOME: malformedHome }).active(),
    ).toThrowError(expect.objectContaining({ code: "HUB_CREDENTIALS_INVALID" }));

    const duplicateHome = mkdtempSync(path.join(tmpdir(), "paseo-hub-credentials-wave210-"));
    homes.push(duplicateHome);
    writeFileSync(
      path.join(duplicateHome, "hub-credentials.json"),
      JSON.stringify({
        version: 1,
        activeOrigin: "https://hub.test",
        credentials: [
          { origin: "https://hub.test", credential: "one" },
          { origin: "https://hub.test:443", credential: "two" },
        ],
      }),
    );
    expect(() =>
      new PrivateHubCredentialStore({ PASEO_HOME: duplicateHome }).active(),
    ).toThrowError(expect.objectContaining({ code: "HUB_CREDENTIALS_INVALID" }));
  });

  it("isolates authority by exact origin and reports missing credentials", () => {
    const stored: HubCredentialStore = {
      active: () => ({ origin: "https://other.test", credential: "other-secret" }),
      get: (origin) =>
        origin === "https://hub.test" ? { origin, credential: "hub-secret" } : null,
      save: () => undefined,
      logoutActive: () => null,
    };

    expect(
      resolveHubCredential({
        options: {},
        env: {},
        credentials: stored,
        origin: "https://hub.test",
      }),
    ).toBe("hub-secret");
    expect(() =>
      resolveHubCredential({
        options: {},
        env: {},
        credentials: stored,
        origin: "https://missing.test",
      }),
    ).toThrowError(
      new HubCommandError(
        "HUB_API_KEY_REQUIRED",
        "No stored Hub login matches https://missing.test. Run `paseo hub login https://missing.test`, pass --api-key <secret>, or set PASEO_HUB_API_KEY.",
      ),
    );
  });

  it("uses explicit authority before environment and stored login without reading credentials", () => {
    let reads = 0;
    const credentials: HubCredentialStore = {
      active: () => ({ origin: "https://stored.test", credential: "stored" }),
      get: () => {
        reads += 1;
        return { origin: "https://explicit.test", credential: "stored" };
      },
      save: () => undefined,
      logoutActive: () => null,
    };

    expect(
      resolveHubOrigin({
        options: { origin: "https://explicit.test" },
        env: { PASEO_HUB_URL: "https://env.test" },
        credentials,
      }),
    ).toBe("https://explicit.test");
    expect(
      resolveHubCredential({
        options: { apiKey: "flag-secret" },
        env: { PASEO_HUB_API_KEY: "env-secret" },
        credentials,
        origin: "https://explicit.test",
      }),
    ).toBe("flag-secret");
    expect(reads).toBe(0);
  });

  it("rejects unsafe authority origins before any stored credential lookup", () => {
    let reads = 0;
    const credentials: HubCredentialStore = {
      active: () => null,
      get: () => {
        reads += 1;
        return null;
      },
      save: () => undefined,
      logoutActive: () => null,
    };

    expect(() =>
      resolveHubOrigin({ options: { origin: "http://remote.test/path" }, env: {}, credentials }),
    ).toThrowError(expect.objectContaining({ code: "HUB_INVALID_ORIGIN" }));
    expect(reads).toBe(0);
    expect(emptyStore().active()).toBeNull();
  });
});
