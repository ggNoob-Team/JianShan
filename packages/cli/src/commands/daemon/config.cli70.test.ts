import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { daemonConfigCommand } from "./config.js";

const mocks = vi.hoisted(() => ({
  initializeDefaultPaseoHome: vi.fn(async () => undefined),
  readDaemonInstance: vi.fn(async (): Promise<{ listen: string } | null> => null),
  resolvePaseoHome: vi.fn(({ PASEO_HOME }: { PASEO_HOME: string }) => PASEO_HOME),
  readPersistedConfig: vi.fn(() => ({
    daemon: {
      password: "super-secret",
      relay: { apiKey: "relay-secret", enabled: true },
    },
    nested: { token: "nested-secret", visible: "keep-me" },
  })),
  getPersistedConfigValue: vi.fn((config: Record<string, unknown>, field: string) => {
    if (field === "daemon.password") return (config.daemon as Record<string, unknown>).password;
    return undefined;
  }),
  editPersistedConfig: vi.fn(),
  connectToDaemon: vi.fn(),
}));

vi.mock("@getpaseo/server/daemon-control", () => ({
  initializeDefaultPaseoHome: mocks.initializeDefaultPaseoHome,
  readDaemonInstance: mocks.readDaemonInstance,
  resolvePaseoHome: mocks.resolvePaseoHome,
}));

vi.mock("@getpaseo/server/configuration", () => ({
  readPersistedConfig: mocks.readPersistedConfig,
  getPersistedConfigValue: mocks.getPersistedConfigValue,
  editPersistedConfig: mocks.editPersistedConfig,
}));

vi.mock("../../utils/client.js", () => ({ connectToDaemon: mocks.connectToDaemon }));

const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

let home: string;

afterAll(() => {
  stdout.mockRestore();
});

describe("daemon config CLI", () => {
  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), "paseo-cli-config-"));
    vi.clearAllMocks();
    mocks.readDaemonInstance.mockResolvedValue(null);
    stdout.mockClear();
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  async function run(...args: string[]) {
    const command = daemonConfigCommand();
    await command.parseAsync(["node", "config", ...args]);
  }

  function output(): Record<string, unknown> {
    const text = stdout.mock.calls
      .map(([chunk]) => String(chunk))
      .join("")
      .trim();
    return JSON.parse(text) as Record<string, unknown>;
  }

  it("redacts sensitive nested values when reading the whole configuration", async () => {
    await run("get", "--home", home);

    expect(output()).toEqual({
      source: "configured",
      path: null,
      set: true,
      value: {
        daemon: {
          password: "[redacted]",
          relay: { apiKey: "[redacted]", enabled: true },
        },
        nested: { token: "[redacted]", visible: "keep-me" },
      },
    });
    expect(mocks.readPersistedConfig).toHaveBeenCalledWith(home);
  });

  it("redacts a sensitive field lookup and reports whether it is set", async () => {
    await run("get", "daemon.password", "--home", home);

    expect(output()).toEqual({
      source: "configured",
      path: "daemon.password",
      set: true,
      value: "[redacted]",
    });
    expect(mocks.getPersistedConfigValue).toHaveBeenCalledWith(
      expect.objectContaining({ daemon: expect.any(Object) }),
      "daemon.password",
    );
  });

  it("parses JSON values and saves them without attempting a daemon reload when offline", async () => {
    await run("set", "daemon.relay.enabled", "false", "--home", home);

    expect(mocks.initializeDefaultPaseoHome).toHaveBeenCalledWith(home);
    expect(mocks.editPersistedConfig).toHaveBeenCalledWith(home, "daemon.relay.enabled", {
      value: false,
    });
    expect(output()).toEqual({
      action: "saved",
      applied: false,
      message: "Saved; not applied to a running daemon",
      nextCommand: `paseo daemon start --home ${JSON.stringify(home)}`,
    });
    expect(mocks.connectToDaemon).not.toHaveBeenCalled();
  });

  it("preserves an unquoted value as a string with --string and can unset it", async () => {
    await run("set", "daemon.hostnames", "dev.example", "--string", "--home", home);
    expect(mocks.editPersistedConfig).toHaveBeenLastCalledWith(home, "daemon.hostnames", {
      value: "dev.example",
    });

    await run("unset", "daemon.hostnames", "--home", home);
    expect(mocks.editPersistedConfig).toHaveBeenLastCalledWith(home, "daemon.hostnames", {
      unset: true,
    });
  });

  it("applies a saved value through the running daemon and closes the client", async () => {
    mocks.readDaemonInstance.mockResolvedValue({ listen: "ws://127.0.0.1:6767" });
    const client = {
      reloadDaemonConfig: vi.fn(async () => ({ applied: true, changed: ["daemon.relay.enabled"] })),
      close: vi.fn(async () => undefined),
    };
    mocks.connectToDaemon.mockResolvedValue(client);

    await run("set", "daemon.relay.enabled", "true", "--home", home);

    expect(client.reloadDaemonConfig).toHaveBeenCalledOnce();
    expect(client.close).toHaveBeenCalledOnce();
    expect(output()).toEqual({
      action: "saved",
      applied: true,
      changed: ["daemon.relay.enabled"],
    });
  });
});
