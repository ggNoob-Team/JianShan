import { describe, expect, it, vi } from "vitest";
import type { HubDaemonClient, HubDaemonConnection } from "./daemon-client.js";
import { withHubDaemon } from "./daemon-client.js";
import { reportHubProgress } from "./reporter.js";

const target = { kind: "endpoint" as const, host: "hub.test:6767" };

function connectionFor(client: HubDaemonClient) {
  return {
    connect: vi.fn(async () => client),
  } satisfies HubDaemonConnection;
}

function daemonClient(close: () => Promise<void>): HubDaemonClient {
  return {
    connectHub: vi.fn(),
    updateHubPermissions: vi.fn(),
    getHubStatus: vi.fn(),
    disconnectHub: vi.fn(),
    getProvidersSnapshot: vi.fn(),
    close,
  };
}

describe("Hub CLI lifecycle helpers", () => {
  it("closes the daemon connection after a successful action", async () => {
    const close = vi.fn(async () => undefined);
    const client = daemonClient(close);
    const connection = connectionFor(client);

    await expect(withHubDaemon(connection, target, async (connected) => connected)).resolves.toBe(
      client,
    );
    expect(connection.connect).toHaveBeenCalledWith(target);
    expect(close).toHaveBeenCalledOnce();
  });

  it("closes the daemon connection when the Hub action fails", async () => {
    const close = vi.fn(async () => undefined);
    const client = daemonClient(close);
    const connection = connectionFor(client);

    await expect(
      withHubDaemon(connection, target, async () => {
        throw new Error("Hub request failed");
      }),
    ).rejects.toThrow("Hub request failed");
    expect(close).toHaveBeenCalledOnce();
  });

  it("suppresses progress for JSON output but reports it for human output", () => {
    const progress = vi.fn();
    const reporter = { progress };

    reportHubProgress(reporter, { json: true }, "hidden progress");
    reportHubProgress(reporter, {}, "visible progress");

    expect(progress).toHaveBeenCalledTimes(1);
    expect(progress).toHaveBeenCalledWith("visible progress");
  });
});
