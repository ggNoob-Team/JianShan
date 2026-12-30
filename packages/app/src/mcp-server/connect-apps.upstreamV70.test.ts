import { describe, expect, it } from "vitest";
import { CONNECT_APPS, connectGuide, snippetText } from "./connect-apps";
import type { McpServerStatus } from "@getpaseo/protocol/messages";

function status(overrides: Partial<McpServerStatus> = {}): McpServerStatus {
  return {
    enabled: true,
    tunnel: null,
    publicUrl: null,
    mcpUrls: ["http://127.0.0.1:6767/mcp"],
    auth: { bearerTokens: true, oauth: false, defaultPermissions: [] },
    ...overrides,
  };
}

describe("MCP connect apps upstream V70", () => {
  it("chooses a token guide for authenticated local access and sign-in for OAuth tunnel access", () => {
    const app = CONNECT_APPS.find((candidate) => candidate.id === "codex");
    const claude = CONNECT_APPS.find((candidate) => candidate.id === "claude");
    if (!app || !claude) throw new Error("required connect apps are missing");
    expect(connectGuide(status(), app, false)).toEqual({
      kind: "ready",
      mode: "token",
      url: "http://127.0.0.1:6767/mcp",
    });
    expect(
      connectGuide(
        status({
          auth: { bearerTokens: false, oauth: true, defaultPermissions: [] },
          publicUrl: "https://public.example/mcp",
          tunnel: {
            providerId: "cloudflared",
            state: "ready",
            url: "https://tunnel.example/mcp",
            stability: "stable",
            detail: null,
            error: null,
          },
          mcpUrls: ["https://tunnel.example/mcp"],
        }),
        claude,
        true,
      ),
    ).toEqual({ kind: "ready", mode: "signIn", url: "https://tunnel.example/mcp" });
    expect(
      snippetText(app!, { url: "http://127.0.0.1:6767/mcp", mode: "token", token: "pmcp_test" }),
    ).toContain("pmcp_test");
  });

  it("returns a no-auth guide when tokens and OAuth are disabled and no connectable URL exists", () => {
    expect(
      connectGuide(
        status({
          auth: { bearerTokens: false, oauth: false, defaultPermissions: [] },
          mcpUrls: [],
        }),
        CONNECT_APPS.find((candidate) => candidate.id === "other") ??
          CONNECT_APPS[CONNECT_APPS.length - 1]!,
        false,
      ),
    ).toEqual({
      kind: "no-url",
    });
  });
});
