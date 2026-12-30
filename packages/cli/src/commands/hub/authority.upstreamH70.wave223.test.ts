import { describe, expect, it, vi } from "vitest";

const adminMocks = vi.hoisted(() => ({
  readAdminServerInfo: vi.fn(),
  resolveAdminListen: vi.fn(() => ({ host: "127.0.0.1", port: 6768 })),
  resolveAdminUrl: vi.fn(() => "http://127.0.0.1:6768/admin"),
  ensureAdminKey: vi.fn(),
  rotateAdminKey: vi.fn(),
  startAdminServer: vi.fn(),
}));
const daemonMocks = vi.hoisted(() => ({
  initializeDefaultPaseoHome: vi.fn(async () => undefined),
}));
vi.mock("@getpaseo/server/admin", () => adminMocks);
vi.mock("@getpaseo/server/daemon-control", () => daemonMocks);
import { createAdminCommand } from "../admin.js";
import { resolveHubCredential, resolveHubOrigin } from "./authority.js";
import { HubCommandError } from "./error.js";
import { CliLoginFlow } from "./login-flow.js";
import { runHubLogout } from "./logout.js";
import type { HubCredentialStore } from "./credentials.js";
import type { HubDaemonClient, HubDaemonConnection } from "./daemon-client.js";

const daemonTarget = { kind: "endpoint" as const, host: "hub.test:6767" };

function credentials(active: { origin: string; credential: string } | null): HubCredentialStore {
  return {
    active: () => active,
    get: (origin) => (active?.origin === origin ? active : null),
    save: () => undefined,
    logoutActive: vi.fn(() => active),
  };
}

describe("Hub authority and command recovery", () => {
  it("resolves origin and credential precedence without crossing scopes", () => {
    const store = credentials({ origin: "https://stored.test", credential: "stored-secret" });
    expect(resolveHubOrigin({ options: {}, env: {}, credentials: store })).toBe(
      "https://stored.test",
    );
    expect(
      resolveHubOrigin({
        options: { origin: "https://flag.test" },
        env: { PASEO_HUB_URL: "https://env.test" },
        credentials: store,
      }),
    ).toBe("https://flag.test");
    expect(
      resolveHubCredential({
        options: { apiKey: "flag-secret" },
        env: { PASEO_HUB_API_KEY: "env-secret" },
        credentials: store,
        origin: "https://flag.test",
      }),
    ).toBe("flag-secret");
    expect(() =>
      resolveHubCredential({
        options: {},
        env: {},
        credentials: store,
        origin: "https://other.test",
      }),
    ).toThrowError(
      new HubCommandError(
        "HUB_API_KEY_REQUIRED",
        "No stored Hub login matches https://other.test. Run `paseo hub login https://other.test`, pass --api-key <secret>, or set PASEO_HUB_API_KEY.",
      ),
    );
  });

  it("continues manual authorization when browser opening fails", async () => {
    let pollCount = 0;
    const instructions: string[] = [];
    const flow = new CliLoginFlow({
      hub: {
        startCliAuthorization: async () => ({
          deviceCode: "device-code-with-more-than-thirty-two-characters",
          userCode: "ABCD-EFGH",
          verificationUri: "https://hub.test/login",
          verificationUriComplete: "https://hub.test/login?code=ABCD-EFGH",
          expiresAt: "2026-12-30T00:01:00.000Z",
          interval: 1,
        }),
        pollCliAuthorization: async () => {
          pollCount += 1;
          return {
            status: "authorized" as const,
            credential: "manual-secret",
            interval: 1,
            organizationId: "org-1",
          };
        },
      },
      waiter: { wait: async () => undefined, now: () => Date.parse("2026-12-30T00:00:00.000Z") },
      browser: {
        open: async () => {
          throw new Error("browser unavailable");
        },
      },
      instructions: (message) => instructions.push(message),
      openBrowser: true,
    });

    await expect(flow.authorize("https://hub.test")).resolves.toBe("manual-secret");
    expect(pollCount).toBe(1);
    expect(instructions).toEqual([
      "Open https://hub.test/login?code=ABCD-EFGH to approve CLI login (code: ABCD-EFGH)",
    ]);
  });

  it("keeps login when an interactive user declines same-origin daemon disconnect", async () => {
    const daemonClient: HubDaemonClient = {
      connectHub: vi.fn(async () => ({
        status: {
          state: "connected",
          daemonId: "daemon-1",
          hubOrigin: "https://hub.test",
          permissions: [],
          connectedAt: null,
          lastError: null,
        },
      })),
      updateHubPermissions: vi.fn(async () => ({
        status: {
          state: "connected",
          daemonId: "daemon-1",
          hubOrigin: "https://hub.test",
          permissions: [],
          connectedAt: null,
          lastError: null,
        },
      })),
      getHubStatus: vi.fn(async () => ({
        status: {
          state: "connected",
          daemonId: "daemon-1",
          hubOrigin: "https://hub.test",
          permissions: [],
          connectedAt: null,
          lastError: null,
        },
      })),
      disconnectHub: vi.fn(async () => ({
        status: {
          state: "not_connected",
          daemonId: null,
          hubOrigin: null,
          permissions: [],
          connectedAt: null,
          lastError: null,
        },
      })),
      getProvidersSnapshot: vi.fn(async () => ({ entries: [] })),
      close: vi.fn(async () => undefined),
    };
    const daemon: HubDaemonConnection = { connect: vi.fn(async () => daemonClient) };
    const store = credentials({ origin: "https://hub.test", credential: "secret" });
    const result = await runHubLogout(
      { daemonTarget },
      {
        credentials: store,
        daemon,
        isInteractive: () => true,
        confirmDisconnect: vi.fn(async () => false),
        reporter: { progress: vi.fn() },
      },
    );
    expect(result.data).toEqual({
      origin: "https://hub.test",
      status: "logged_out",
      daemonDisconnected: false,
    });
    expect(daemon.connect).toHaveBeenCalledOnce();
    expect(store.logoutActive).toHaveBeenCalledOnce();
  });

  it("renders an admin URL read failure without starting a sidecar", async () => {
    adminMocks.readAdminServerInfo.mockRejectedValue(new Error("admin state unavailable"));
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const exit = vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new Error(`exit:${String(code)}`);
    });
    await expect(
      createAdminCommand().parseAsync(["node", "admin", "url", "--home", "/tmp/admin-upstream"]),
    ).rejects.toThrow("exit:1");
    expect(adminMocks.startAdminServer).not.toHaveBeenCalled();
    expect(String(stderr.mock.calls[0]?.[0])).toContain("admin state unavailable");
    exit.mockRestore();
    stderr.mockRestore();
  });
});
