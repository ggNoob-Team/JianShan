import { describe, expect, it } from "vitest";
import { fakeCredential, fakeStatus, fakeTunnelStatus } from "./test-fixtures";
import {
  credentialAccess,
  defaultAccessSelection,
  hostMcpUrls,
  isAuthenticated,
  localMcpUrl,
  mcpUrlKind,
  tunnelView,
} from "./presentation";

describe("MCP server presentation upstream V70", () => {
  it("classifies public, tunnel, LAN, and local addresses without trusting malformed origins", () => {
    const status = fakeStatus({
      publicUrl: "https://paseo.example/mcp",
      tunnel: {
        providerId: "cloudflared",
        state: "ready",
        url: "https://tunnel.example/mcp",
        stability: "stable",
        detail: null,
        error: null,
      },
      mcpUrls: [
        "https://paseo.example/mcp",
        "https://tunnel.example/mcp",
        "http://192.168.1.4:6767/mcp",
        "http://127.0.0.1:6767/mcp",
      ],
    });

    expect(localMcpUrl(status)).toBe("http://127.0.0.1:6767/mcp");
    expect(mcpUrlKind(status, "https://paseo.example/mcp")).toBe("public");
    expect(mcpUrlKind(status, "https://tunnel.example/mcp")).toBe("tunnel");
    expect(mcpUrlKind(status, "http://192.168.1.4:6767/mcp")).toBe("network");
    expect(mcpUrlKind(status, "not a url")).toBe("network");
    expect(hostMcpUrls(status)).toEqual([
      "http://192.168.1.4:6767/mcp",
      "http://127.0.0.1:6767/mcp",
    ]);
  });

  it("renders tunnel lifecycle states and authentication requirements from offline status", () => {
    expect(
      tunnelView(
        fakeStatus({ auth: { bearerTokens: false, oauth: false, defaultPermissions: [] } }),
      ),
    ).toEqual({
      kind: "none",
      requiresAuth: true,
    });
    expect(
      tunnelView(
        fakeStatus({
          enabled: false,
          tunnel: {
            providerId: "cloudflared",
            state: "closed",
            url: "https://tunnel.example/mcp",
            stability: "stable",
            detail: null,
            error: null,
          },
        }),
      ),
    ).toEqual({
      kind: "waiting",
      providerId: "cloudflared",
    });
    expect(
      tunnelView(
        fakeStatus({
          tunnel: {
            providerId: "cloudflared",
            state: "reconnecting",
            url: "https://tunnel.example/mcp",
            stability: "ephemeral",
            detail: null,
            error: null,
          },
        }),
      ),
    ).toEqual({
      kind: "connecting",
      providerId: "cloudflared",
      url: null,
      reconnecting: true,
    });
    expect(tunnelView(fakeTunnelStatus("https://tunnel.example/mcp", "ephemeral"))).toEqual({
      kind: "ready",
      providerId: "cloudflared",
      url: "https://tunnel.example/mcp/mcp",
      ephemeral: true,
    });
    expect(
      tunnelView(
        fakeStatus({
          tunnel: {
            providerId: "cloudflared",
            state: "closed",
            url: "https://tunnel.example/mcp",
            stability: "stable",
            detail: "closed by provider",
            error: "network down",
          },
        }),
      ),
    ).toEqual({
      kind: "failed",
      providerId: "cloudflared",
      error: "network down",
    });
    expect(isAuthenticated(fakeStatus())).toBe(true);
  });

  it("normalizes credential access and default permission selection", () => {
    expect(
      credentialAccess(fakeCredential({ permissions: ["daemon.read", "workspace.read"] })),
    ).toEqual({
      kind: "preset",
      preset: "read",
    });
    expect(credentialAccess(fakeCredential({ permissions: ["workspace.write"] }))).toEqual({
      kind: "custom",
      permissions: "workspace.write",
    });
    expect(defaultAccessSelection([])).toBe("none");
    expect(defaultAccessSelection(["daemon.read", "workspace.read"])).toBe("read");
    expect(defaultAccessSelection(["workspace.write"])).toBe("custom");
  });
});
