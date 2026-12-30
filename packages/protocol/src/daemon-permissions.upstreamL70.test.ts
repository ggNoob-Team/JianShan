import { describe, expect, it } from "vitest";

import { DAEMON_PERMISSIONS, DaemonPermissionSchema } from "./daemon-permissions.js";
import {
  MCP_SERVER_PERMISSION_PRESETS,
  matchMcpServerPermissionPreset,
  McpServerAuthSettingsSchema,
  McpServerConfigureRequestSchema,
  McpServerStatusSchema,
} from "./mcp-server.js";

describe("daemon permission compatibility contract", () => {
  it("accepts every published permission and rejects unknown grants", () => {
    expect(DAEMON_PERMISSIONS).toEqual([
      "daemon.read",
      "daemon.manage",
      "tunnel.manage",
      "access.manage",
      "workspace.read",
      "workspace.write",
      "workspace.manage",
      "automation.manage",
      "hub.execute",
    ]);
    for (const permission of DAEMON_PERMISSIONS) {
      expect(DaemonPermissionSchema.parse(permission)).toBe(permission);
    }
    expect(() => DaemonPermissionSchema.parse("workspace.admin")).toThrow();
  });

  it("matches permission presets independent of order and keeps custom combinations custom", () => {
    expect(
      matchMcpServerPermissionPreset([...MCP_SERVER_PERMISSION_PRESETS.read].toReversed()),
    ).toBe("read");
    expect(matchMcpServerPermissionPreset(MCP_SERVER_PERMISSION_PRESETS.orchestrate)).toBe(
      "orchestrate",
    );
    expect(matchMcpServerPermissionPreset(["daemon.read", "workspace.read"])).toBe("read");
    expect(matchMcpServerPermissionPreset(["daemon.read", "workspace.read", "hub.execute"])).toBe(
      null,
    );
    expect(matchMcpServerPermissionPreset(["daemon.read", "daemon.read"])).toBe(null);
  });

  it("preserves old auth payloads while accepting newer optional OAuth fields", () => {
    const oldAuth = McpServerAuthSettingsSchema.parse({
      bearerTokens: true,
      defaultPermissions: ["daemon.read"],
    });
    expect(oldAuth).toEqual({ bearerTokens: true, defaultPermissions: ["daemon.read"] });
    expect(
      McpServerAuthSettingsSchema.parse({
        bearerTokens: false,
        oauth: true,
        defaultPermissions: ["workspace.read", "workspace.write"],
      }),
    ).toEqual({
      bearerTokens: false,
      oauth: true,
      defaultPermissions: ["workspace.read", "workspace.write"],
    });

    const status = McpServerStatusSchema.parse({
      enabled: true,
      tunnel: null,
      publicUrl: null,
      mcpUrls: ["https://mcp.example.test"],
      auth: oldAuth,
    });
    expect(status.auth).toEqual(oldAuth);
  });

  it("normalizes configure requests with optional permission patches", () => {
    expect(
      McpServerConfigureRequestSchema.parse({
        type: "mcp_server.configure.request",
        requestId: "req-1",
        enabled: true,
      }),
    ).toEqual({ type: "mcp_server.configure.request", requestId: "req-1", enabled: true });
    expect(
      McpServerConfigureRequestSchema.parse({
        type: "mcp_server.configure.request",
        requestId: "req-2",
        auth: {
          bearerTokens: true,
          defaultPermissions: ["daemon.read"],
        },
      }),
    ).toEqual({
      type: "mcp_server.configure.request",
      requestId: "req-2",
      auth: { bearerTokens: true, defaultPermissions: ["daemon.read"] },
    });
    expect(
      McpServerConfigureRequestSchema.parse({
        type: "mcp_server.configure.request",
        requestId: "req-3",
        auth: { defaultPermissions: ["daemon.read"] },
      }),
    ).toEqual({
      type: "mcp_server.configure.request",
      requestId: "req-3",
      auth: { defaultPermissions: ["daemon.read"] },
    });
  });
});
