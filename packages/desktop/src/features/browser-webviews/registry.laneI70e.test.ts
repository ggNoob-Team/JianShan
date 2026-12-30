import { describe, expect, it } from "vitest";
import { PaseoBrowserWebviewRegistry } from "./registry.js";

describe("browser webview registry lane I behavior", () => {
  it("keeps browser identity unique per host and moves the old guest out of authority", () => {
    const registry = new PaseoBrowserWebviewRegistry();
    registry.registerWorkspace({
      browserId: "browser-a",
      serverId: "server-a",
      workspaceId: "workspace-a",
    });
    registry.registerWebContents({
      webContentsId: 101,
      browserId: "browser-a",
      hostWebContentsId: 1,
    });
    registry.setWorkspaceActiveBrowser({
      hostWebContentsId: 1,
      serverId: "server-a",
      workspaceId: "workspace-a",
      browserId: "browser-a",
    });
    registry.registerWebContents({
      webContentsId: 202,
      browserId: "browser-a",
      hostWebContentsId: 1,
    });

    expect(registry.getRegistrationForWebContents(101)).toBeNull();
    expect(registry.getRegistrationForWebContents(202)).toEqual({
      browserId: "browser-a",
      hostWebContentsId: 1,
    });
    expect(registry.getWebContentsIdForBrowserInHostWindow(1, "browser-a")).toBe(202);
    expect(registry.getActiveBrowserIdForHostWindow(1)).toBe("browser-a");
  });

  it("tracks workspace filtering and most-recent active selections across hosts", () => {
    const registry = new PaseoBrowserWebviewRegistry();
    registry.registerWebContents({
      webContentsId: 11,
      browserId: "browser-a",
      hostWebContentsId: 1,
    });
    registry.registerWebContents({
      webContentsId: 22,
      browserId: "browser-b",
      hostWebContentsId: 2,
    });
    registry.registerWorkspace({
      browserId: "browser-a",
      serverId: "server-a",
      workspaceId: "workspace-a",
    });
    registry.registerWorkspace({
      browserId: "browser-b",
      serverId: "server-a",
      workspaceId: "workspace-a",
    });
    registry.setWorkspaceActiveBrowser({
      hostWebContentsId: 1,
      serverId: "server-a",
      workspaceId: "workspace-a",
      browserId: "browser-a",
    });
    registry.setWorkspaceActiveBrowser({
      hostWebContentsId: 2,
      serverId: "server-a",
      workspaceId: "workspace-a",
      browserId: "browser-b",
    });

    expect(registry.listBrowserIds()).toEqual(["browser-a", "browser-b"]);
    expect(
      registry.listBrowserIdsForWorkspace({ serverId: "server-a", workspaceId: "workspace-a" }),
    ).toEqual(["browser-a", "browser-b"]);
    expect(
      registry.listBrowserIdsForWorkspace({ serverId: "server-a", workspaceId: "workspace-b" }),
    ).toEqual([]);
    expect(
      registry.getMostRecentActiveBrowserIdForWorkspace({
        serverId: "server-a",
        workspaceId: "workspace-a",
      }),
    ).toBe("browser-b");

    registry.setWorkspaceActiveBrowser({
      hostWebContentsId: 2,
      serverId: "server-a",
      workspaceId: "workspace-a",
      browserId: null,
    });
    expect(
      registry.getActiveBrowserIdForWorkspaceInHostWindow(2, {
        serverId: "server-a",
        workspaceId: "workspace-a",
      }),
    ).toBeNull();
    expect(
      registry.getMostRecentActiveBrowserIdForWorkspace({
        serverId: "server-a",
        workspaceId: "workspace-a",
      }),
    ).toBe("browser-a");
  });

  it("removes browser, workspace, and active references together", () => {
    const registry = new PaseoBrowserWebviewRegistry();
    registry.registerWebContents({
      webContentsId: 31,
      browserId: "browser-a",
      hostWebContentsId: 3,
    });
    registry.registerWorkspace({
      browserId: "browser-a",
      serverId: "server-a",
      workspaceId: "workspace-a",
    });
    registry.setWorkspaceActiveBrowser({
      hostWebContentsId: 3,
      serverId: "server-a",
      workspaceId: "workspace-a",
      browserId: "browser-a",
    });

    registry.unregisterBrowser("browser-a");

    expect(registry.listBrowserIds()).toEqual([]);
    expect(registry.getActiveBrowserIdForHostWindow(3)).toBeNull();
    expect(registry.getWebContentsIdForBrowserInHostWindow(3, "browser-a")).toBeNull();
  });
});
