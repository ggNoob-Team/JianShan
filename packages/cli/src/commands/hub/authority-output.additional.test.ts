import { describe, expect, it } from "vitest";
import { resolveHubCredential, resolveHubOrigin } from "./authority.js";
import type { HubCredentialStore } from "./credentials.js";
import { hubStatusResult } from "./status-output.js";
import { HubCommandError } from "./error.js";
import { render } from "../../output/render.js";

function credentials(): HubCredentialStore {
  return {
    active: () => ({ origin: "https://stored.example", credential: "stored-key" }),
    get: (origin: string) =>
      origin === "https://stored.example" ? { origin, credential: "stored-key" } : null,
    save: () => {},
    logoutActive: () => null,
  };
}

function emptyCredentials(): HubCredentialStore {
  return { active: () => null, get: () => null, save: () => {}, logoutActive: () => null };
}

describe("Hub CLI authority and status output", () => {
  it("selects origin precedence and credential sources", () => {
    expect(resolveHubOrigin({ options: {}, env: {}, credentials: credentials() })).toBe(
      "https://stored.example",
    );
    expect(
      resolveHubOrigin({
        options: { origin: "https://explicit.example/" },
        env: {},
        credentials: credentials(),
      }),
    ).toBe("https://explicit.example");
    expect(
      resolveHubCredential({
        options: { apiKey: "explicit" },
        env: {},
        credentials: credentials(),
        origin: "https://other.example",
      }),
    ).toBe("explicit");
    expect(
      resolveHubCredential({
        options: {},
        env: {},
        credentials: credentials(),
        origin: "https://stored.example",
      }),
    ).toBe("stored-key");
  });

  it("explains missing credentials and renders permissions in status output", () => {
    expect(() =>
      resolveHubCredential({
        options: {},
        env: {},
        credentials: emptyCredentials(),
        origin: "https://hub.example",
      }),
    ).toThrow(HubCommandError);
    const result = hubStatusResult(
      {
        state: "connected",
        daemonId: "daemon-1",
        hubOrigin: "https://hub.example",
        permissions: ["read", "write"],
        connectedAt: "2026-12-28T00:00:00Z",
        lastError: null,
      },
      "using cached credentials",
    );
    const text = render(result, { noColor: true });
    expect(text).toContain("connected");
    expect(text).toContain("read, write");
    expect(text).toContain("using cached credentials");
  });
});
