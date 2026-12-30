import { describe, expect, it, vi } from "vitest";
import type { HubDaemonClient, HubDaemonConnection, HubStatus } from "./daemon-client.js";
import { runHubPermissionChange, runHubPermissionsList } from "./permissions.js";

const daemonTarget = { kind: "endpoint" as const, host: "hub.test:6767" };

function status(permissions: string[] = ["hub.execute"]): HubStatus {
  return {
    state: "connected",
    daemonId: "daemon-1",
    hubOrigin: "https://hub.test",
    permissions,
    connectedAt: "2026-12-30T00:00:00.000Z",
    lastError: null,
  };
}

function connection(client: HubDaemonClient): HubDaemonConnection {
  return { connect: vi.fn(async () => client) };
}

describe("Hub permission command behavior", () => {
  it("lists connected Hub permissions with user-facing descriptions and closes", async () => {
    const client: HubDaemonClient = {
      connectHub: vi.fn(),
      updateHubPermissions: vi.fn(),
      disconnectHub: vi.fn(),
      getProvidersSnapshot: vi.fn(),
      getHubStatus: vi.fn(async () => ({ status: status(["hub.execute", "custom.scope"]) })),
      close: vi.fn(async () => undefined),
    };
    const result = await runHubPermissionsList(
      { daemonTarget },
      { daemon: connection(client), reporter: { progress: vi.fn() } },
    );

    expect(result.data).toEqual([
      { permission: "hub.execute", description: "Run agents for Hub automations" },
      { permission: "custom.scope", description: "custom.scope" },
    ]);
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("grants a permission with the exact in-memory payload and reports progress", async () => {
    const updated = status(["hub.execute"]);
    const client: HubDaemonClient = {
      connectHub: vi.fn(),
      disconnectHub: vi.fn(),
      getProvidersSnapshot: vi.fn(),
      getHubStatus: vi.fn(async () => ({ status: status([]) })),
      updateHubPermissions: vi.fn(async () => ({ status: updated })),
      close: vi.fn(async () => undefined),
    };
    const progress = vi.fn();
    const result = await runHubPermissionChange(
      "grant",
      "hub.execute",
      { daemonTarget },
      { daemon: connection(client), reporter: { progress } },
    );

    expect(client.updateHubPermissions).toHaveBeenCalledWith({ grant: ["hub.execute"] });
    expect(progress).toHaveBeenCalledWith("Granted hub.execute to https://hub.test");
    expect(result.data[0]).toMatchObject({ state: "connected", permissions: "hub.execute" });
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("revokes without emitting progress in JSON mode and closes the connection", async () => {
    const client: HubDaemonClient = {
      connectHub: vi.fn(),
      disconnectHub: vi.fn(),
      getProvidersSnapshot: vi.fn(),
      getHubStatus: vi.fn(async () => ({ status: status(["hub.execute"]) })),
      updateHubPermissions: vi.fn(async () => ({ status: status([]) })),
      close: vi.fn(async () => undefined),
    };
    const progress = vi.fn();
    await runHubPermissionChange(
      "revoke",
      "hub.execute",
      { daemonTarget, json: true },
      { daemon: connection(client), reporter: { progress } },
    );

    expect(client.updateHubPermissions).toHaveBeenCalledWith({ revoke: ["hub.execute"] });
    expect(progress).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("keeps a failed update retryable and releases each failed connection", async () => {
    const client: HubDaemonClient = {
      connectHub: vi.fn(),
      disconnectHub: vi.fn(),
      getProvidersSnapshot: vi.fn(),
      getHubStatus: vi.fn(async () => ({ status: status([]) })),
      updateHubPermissions: vi
        .fn()
        .mockRejectedValueOnce(new Error("Hub permission write failed"))
        .mockResolvedValueOnce({ status: status(["hub.execute"]) }),
      close: vi.fn(async () => undefined),
    };
    const dependencies = { daemon: connection(client), reporter: { progress: vi.fn() } };

    await expect(
      runHubPermissionChange("grant", "hub.execute", { daemonTarget }, dependencies),
    ).rejects.toThrow("Hub permission write failed");
    const result = await runHubPermissionChange(
      "grant",
      "hub.execute",
      { daemonTarget },
      dependencies,
    );
    expect(result.data[0]).toMatchObject({ permissions: "hub.execute" });
    expect(client.updateHubPermissions).toHaveBeenCalledTimes(2);
    expect(client.close).toHaveBeenCalledTimes(2);
  });
});
