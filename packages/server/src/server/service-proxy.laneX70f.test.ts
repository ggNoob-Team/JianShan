import net from "node:net";
import { describe, expect, test } from "vitest";
import { TunnelManager } from "./tunnels/manager.js";
import {
  closeServiceTunnel,
  closeWorkspaceServiceTunnels,
  openServiceTunnel,
} from "./tunnels/service-tunnels.js";

async function listen(): Promise<{ port: number; close(): Promise<void> }> {
  const server = net.createServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing local service address");
  return {
    port: address.port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("service tunnel lifecycle migration", () => {
  test("reopens a replaced service route without affecting another workspace", async () => {
    const local = await listen();
    const closed: string[] = [];
    const manager = new TunnelManager();
    manager.registerProvider({
      id: "offline-provider",
      pluginId: "offline-plugin",
      label: "Offline",
      status: async () => ({ status: "available" }),
      open: (id, _target, callbacks) => {
        queueMicrotask(() =>
          callbacks.onEvent({ type: "ready", url: "https://offline.test", stability: "ephemeral" }),
        );
        return {
          close: async () => {
            closed.push(id);
            callbacks.onClosed();
          },
        };
      },
    });
    try {
      const first = await openServiceTunnel(manager, {
        workspaceId: "workspace-a",
        scriptName: "web",
        providerId: "offline-provider",
        port: local.port,
        branchName: "main",
        projectName: "paseo",
      });
      const sibling = await openServiceTunnel(manager, {
        workspaceId: "workspace-b",
        scriptName: "web",
        providerId: "offline-provider",
        port: local.port,
        branchName: "main",
        projectName: "paseo",
      });
      await expect(
        openServiceTunnel(manager, {
          workspaceId: "workspace-a",
          scriptName: "web",
          providerId: "offline-provider",
          port: local.port,
          branchName: "main",
          projectName: "paseo",
        }),
      ).rejects.toThrow("already active");
      await expect(closeServiceTunnel(manager, "workspace-a", "web")).resolves.toBe(true);
      const reopened = await openServiceTunnel(manager, {
        workspaceId: "workspace-a",
        scriptName: "web",
        providerId: "offline-provider",
        port: local.port,
        branchName: "feature/new",
        projectName: "paseo",
      });
      expect(reopened.id).toBe(first.id);
      expect(
        manager
          .listExposures()
          .map((item) => item.id)
          .sort(),
      ).toEqual([first.id, sibling.id].sort());
      expect(closed).toEqual([first.id]);
    } finally {
      await closeWorkspaceServiceTunnels(manager, "workspace-a");
      await closeWorkspaceServiceTunnels(manager, "workspace-b");
      await local.close();
    }
  });
});
