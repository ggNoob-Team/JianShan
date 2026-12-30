import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { PrivateHubCredentialStore } from "./credentials.js";

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

describe("Hub credential store isolated persistence", () => {
  it("saves normalized origins, reopens them, switches active scope, and logs out only active", () => {
    const home = mkdtempSync(path.join(tmpdir(), "paseo-hub-credentials-upstream-"));
    homes.push(home);
    const first = new PrivateHubCredentialStore({ PASEO_HOME: home });
    first.save({ origin: "https://hub.test:443", credential: "first-secret" });
    first.save({ origin: "https://other.test", credential: "second-secret" });

    const reopened = new PrivateHubCredentialStore({ PASEO_HOME: home });
    expect(reopened.active()).toEqual({
      origin: "https://other.test",
      credential: "second-secret",
    });
    expect(reopened.get("https://hub.test")).toEqual({
      origin: "https://hub.test",
      credential: "first-secret",
    });
    expect(reopened.logoutActive()).toEqual({
      origin: "https://other.test",
      credential: "second-secret",
    });
    const afterLogout = new PrivateHubCredentialStore({ PASEO_HOME: home });
    expect(afterLogout.active()).toBeNull();
    expect(afterLogout.get("https://hub.test")).toEqual({
      origin: "https://hub.test",
      credential: "first-secret",
    });
  });

  it("rejects malformed persisted credentials and repairs a permissive file mode", () => {
    const home = mkdtempSync(path.join(tmpdir(), "paseo-hub-credentials-invalid-"));
    homes.push(home);
    const file = path.join(home, "hub-credentials.json");
    writeFileSync(
      file,
      JSON.stringify({ version: 1, activeOrigin: "https://hub.test", credentials: [] }),
    );
    chmodSync(file, 0o644);

    expect(() => new PrivateHubCredentialStore({ PASEO_HOME: home }).active()).toThrowError(
      expect.objectContaining({ code: "HUB_CREDENTIALS_INVALID" }),
    );

    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        activeOrigin: "https://hub.test",
        credentials: [{ origin: "https://hub.test", credential: "secret" }],
      }),
    );
    chmodSync(file, 0o644);
    expect(new PrivateHubCredentialStore({ PASEO_HOME: home }).active()).toEqual({
      origin: "https://hub.test",
      credential: "secret",
    });
    expect(JSON.parse(readFileSync(file, "utf8")).activeOrigin).toBe("https://hub.test");
  });

  it("reports storage failure without falling back to another scope", () => {
    const home = mkdtempSync(path.join(tmpdir(), "paseo-hub-credentials-storage-"));
    homes.push(home);
    const blocked = path.join(home, "hub-credentials.json");
    writeFileSync(blocked, "not-a-directory");

    expect(() =>
      new PrivateHubCredentialStore({ PASEO_HOME: blocked }).save({
        origin: "https://hub.test",
        credential: "secret",
      }),
    ).toThrowError(expect.objectContaining({ code: "HUB_CREDENTIALS_UNAVAILABLE" }));
  });
});
