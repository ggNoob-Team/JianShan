import { describe, expect, it, vi } from "vitest";
import { runHubLogout } from "./logout.js";
import type { HubCredentialStore } from "./credentials.js";

const daemonTarget = { kind: "endpoint" as const, host: "hub.test:6767" };
function credentials(record: { origin: string; credential: string } | null): HubCredentialStore {
  return {
    active: () => record,
    get: () => record,
    save: () => undefined,
    logoutActive: vi.fn(() => record),
  };
}

describe("Hub logout recovery", () => {
  it("logs out without daemon inspection in JSON mode", async () => {
    const daemon = { connect: vi.fn(), close: vi.fn() };
    const store = credentials({ origin: "https://hub.test", credential: "secret" });
    const result = await runHubLogout(
      { daemonTarget, json: true },
      {
        credentials: store,
        daemon,
        isInteractive: () => true,
        confirmDisconnect: vi.fn(),
        reporter: { progress: vi.fn() },
      },
    );

    expect(result.data).toEqual({
      origin: "https://hub.test",
      status: "logged_out",
      daemonDisconnected: false,
    });
    expect(daemon.connect).not.toHaveBeenCalled();
  });

  it("returns not-logged-in without touching daemon or credentials", async () => {
    const daemon = { connect: vi.fn() };
    const result = await runHubLogout(
      { daemonTarget },
      {
        credentials: credentials(null),
        daemon,
        isInteractive: () => true,
        confirmDisconnect: vi.fn(),
        reporter: { progress: vi.fn() },
      },
    );
    expect(result.data).toEqual({
      origin: null,
      status: "not_logged_in",
      daemonDisconnected: false,
    });
    expect(daemon.connect).not.toHaveBeenCalled();
  });
});
