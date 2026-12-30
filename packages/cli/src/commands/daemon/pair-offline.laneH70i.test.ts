import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ connectToDaemon: vi.fn() }));
vi.mock("../../utils/client.js", () => ({ connectToDaemon: mocks.connectToDaemon }));

import { printDirectConnectionGuidance, runPairCommand } from "./pair.js";

const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
const consoleLog = vi.spyOn(console, "log").mockImplementation(() => undefined);

afterEach(() => {
  vi.clearAllMocks();
  stderr.mockClear();
  stdout.mockClear();
  consoleLog.mockClear();
  process.exitCode = undefined;
});

describe("daemon pairing offline output", () => {
  it("prints direct connection guidance with the security documentation link", () => {
    printDirectConnectionGuidance();

    expect(consoleLog.mock.calls.map(([message]) => String(message))).toEqual([
      "Daemon is running with relay off.",
      "To connect another device directly, use the daemon's TCP address over your LAN, Tailscale, or another VPN.",
      "Learn more: https://paseo.sh/docs/security#direct-connections",
    ]);
  });

  it("returns a structured relay-disabled error and closes the remote pairing client", async () => {
    const client = {
      getLastServerInfoMessage: vi.fn(() => ({
        features: { daemonStatusRpc: true, relayConfig: true },
      })),
      getDaemonPairingOffer: vi.fn(async () => ({ relayEnabled: false, url: null, qr: null })),
      close: vi.fn(async () => undefined),
    };
    mocks.connectToDaemon.mockResolvedValue(client);

    await runPairCommand({
      daemonTarget: { kind: "endpoint", host: "remote.test:6767" },
      json: true,
      role: "member",
    });

    expect(JSON.parse(String(stderr.mock.calls[0]?.[0]))).toEqual({
      code: "RELAY_DISABLED",
      message: "Relay pairing is disabled for this daemon.",
      action: "Run paseo daemon pair --relay --json to enable it explicitly.",
    });
    expect(process.exitCode).toBe(1);
    expect(client.close).toHaveBeenCalledOnce();
  });
});
