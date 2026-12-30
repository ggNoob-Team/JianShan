import { describe, expect, it } from "vitest";
import { createPluginHostNavigation } from "./host-navigation-model";

describe("plugin host navigation transitions", () => {
  it("routes agent and workspace opens to the explicit destination host", () => {
    const destinations: unknown[] = [];
    const navigation = createPluginHostNavigation("local", {
      browserAvailable: false,
      openAgent: (input) => {
        const route = `/h/${input.serverId}/agent/${input.agentId}`;
        destinations.push({ kind: "agent", ...input });
        return route;
      },
      openWorkspace: (input) => {
        const route = `/h/${input.serverId}/workspace/${input.workspaceId}`;
        destinations.push({ kind: "workspace", ...input });
        return route;
      },
      resolveWorkspace: () => null,
      createBrowser: () => ({ browserId: "unused" }),
      isHostRegistered: () => true,
      focusHost: () => {},
    });

    navigation.openAgent({ agentId: "agent-1", serverId: "remote" });
    navigation.openWorkspace({ workspaceId: "workspace-1", serverId: "remote" });

    expect(destinations).toEqual([
      { kind: "agent", serverId: "remote", agentId: "agent-1" },
      { kind: "workspace", serverId: "remote", workspaceId: "workspace-1" },
    ]);
  });

  it("does not create a browser when URL or workspace validation fails", () => {
    const browsers: string[] = [];
    const navigation = createPluginHostNavigation("local", {
      browserAvailable: true,
      openAgent() {
        return "/h/local/agent/agent-1";
      },
      openWorkspace() {
        return "/h/local/workspace/ws";
      },
      resolveWorkspace: () => null,
      isHostRegistered: () => true,
      focusHost: () => {},
      createBrowser: ({ initialUrl }) => {
        browsers.push(initialUrl);
        return { browserId: "browser-1" };
      },
    });

    expect(() =>
      navigation.openBrowser!({ url: "javascript:alert(1)", workspaceId: "ws" }),
    ).toThrow("HTTP(S)");
    expect(() =>
      navigation.openBrowser!({ url: "https://example.com", workspaceId: "ws" }),
    ).toThrow("Workspace is unavailable");
    expect(browsers).toEqual([]);
  });
});
