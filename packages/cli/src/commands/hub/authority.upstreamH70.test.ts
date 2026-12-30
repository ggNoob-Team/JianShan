import { describe, expect, it } from "vitest";
import { HubCommandError } from "./error.js";
import { resolveHubCredential, resolveHubOrigin, type HubAuthorityOptions } from "./authority.js";
import type { HubCredentialStore, StoredHubCredential } from "./credentials.js";

function store(
  active: StoredHubCredential | null,
  records: readonly StoredHubCredential[] = [],
): HubCredentialStore {
  return {
    active: () => active,
    get: (origin) => records.find((record) => record.origin === origin) ?? null,
    save: () => undefined,
    logoutActive: () => active,
  };
}

describe("Hub authority resolution boundaries", () => {
  it("uses explicit origin, environment origin, active login, then hosted default", () => {
    const options: HubAuthorityOptions = {};
    expect(
      resolveHubOrigin({
        options: { origin: "https://explicit.test/" },
        env: {},
        credentials: store(null),
      }),
    ).toBe("https://explicit.test");
    expect(
      resolveHubOrigin({
        options,
        env: { PASEO_HUB_URL: "https://env.test" },
        credentials: store(null),
      }),
    ).toBe("https://env.test");
    expect(
      resolveHubOrigin({
        options,
        env: {},
        credentials: store({ origin: "https://active.test", credential: "secret" }),
      }),
    ).toBe("https://active.test");
    expect(resolveHubOrigin({ options, env: {}, credentials: store(null) })).toBe(
      "https://hub.paseo.sh",
    );
  });

  it("selects explicit and environment credentials before exact-origin storage", () => {
    const credentials = store({ origin: "https://hub.test", credential: "stored" }, [
      { origin: "https://hub.test", credential: "stored" },
    ]);
    expect(
      resolveHubCredential({
        options: { apiKey: "flag" },
        env: { PASEO_HUB_API_KEY: "env" },
        credentials,
        origin: "https://hub.test",
      }),
    ).toBe("flag");
    expect(
      resolveHubCredential({
        options: {},
        env: { PASEO_HUB_API_KEY: "env" },
        credentials,
        origin: "https://hub.test",
      }),
    ).toBe("env");
    expect(
      resolveHubCredential({ options: {}, env: {}, credentials, origin: "https://hub.test" }),
    ).toBe("stored");
  });

  it("keeps credentials origin-scoped and reports missing authority with an actionable error", () => {
    const credentials = store(null, [{ origin: "https://other.test", credential: "wrong-scope" }]);
    expect(() =>
      resolveHubCredential({ options: {}, env: {}, credentials, origin: "https://hub.test" }),
    ).toThrowError(
      new HubCommandError(
        "HUB_API_KEY_REQUIRED",
        "No stored Hub login matches https://hub.test. Run `paseo hub login https://hub.test`, pass --api-key <secret>, or set PASEO_HUB_API_KEY.",
      ),
    );
    expect(() =>
      resolveHubOrigin({ options: { origin: "http://remote.test" }, env: {}, credentials }),
    ).toThrowError(expect.objectContaining({ code: "HUB_INVALID_ORIGIN" }));
  });
});
