import { describe, expect, it } from "vitest";

import {
  buildAgentAttentionNotificationPayload,
  findLatestAssistantMessageFromTimeline,
  findLatestPermissionRequest,
  type NotificationPermissionRequest,
} from "./agent-attention-notification.js";
import {
  buildAgentDeepLink,
  buildAgentDeepLinkRoute,
  parseAgentDeepLink,
} from "./agent-deep-link.js";
import {
  formatPluginIdentity,
  formatPluginInstallation,
  formatPluginSourceReference,
  parsePluginSourceReference,
} from "./plugin-source-reference.js";

describe("attention notification protocol", () => {
  it("finds contiguous streamed assistant chunks and latest permissions", () => {
    expect(
      findLatestAssistantMessageFromTimeline([
        { type: "assistant_message", text: "old" },
        { type: "tool", text: "tool" },
        { type: "assistant_message", text: "new " },
        { type: "assistant_message", text: "message" },
      ]),
    ).toBe("new message");
    expect(
      findLatestAssistantMessageFromTimeline([{ type: "tool" }, { type: "other", text: "x" }]),
    ).toBeNull();
    const first = { id: "1", provider: "pi", name: "one", kind: "tool" as const };
    const second = { id: "2", provider: "pi", name: "two", kind: "question" as const };
    const permissions = new Map<string, NotificationPermissionRequest>([
      [first.id, first],
      [second.id, second],
    ]);
    expect(findLatestPermissionRequest(permissions)).toEqual(second);
    expect(findLatestPermissionRequest(new Map())).toBeNull();
  });

  it("builds markdown-clean previews and reason-specific fallbacks", () => {
    expect(
      buildAgentAttentionNotificationPayload({
        reason: "finished",
        serverId: "s",
        workspaceId: "w",
        agentId: "a",
        assistantMessage: "# Done\n\n**Built** [the app](https://example.test)\n```\ncode\n```",
      }),
    ).toEqual({
      title: "Agent finished",
      body: "Done Built the app code",
      data: { serverId: "s", workspaceId: "w", agentId: "a", reason: "finished" },
    });
    expect(
      buildAgentAttentionNotificationPayload({
        reason: "finished",
        serverId: "s",
        workspaceId: "w",
        agentId: "a",
        assistantMessage: "   ",
      }).body,
    ).toBe("Finished working.");
    expect(
      buildAgentAttentionNotificationPayload({
        reason: "error",
        serverId: "s",
        workspaceId: "w",
        agentId: "a",
        assistantMessage: "ignored",
      }).body,
    ).toBe("Encountered an error.");
    expect(
      buildAgentAttentionNotificationPayload({
        reason: "permission",
        serverId: "s",
        workspaceId: "w",
        agentId: "a",
        permissionRequest: {
          id: "p",
          provider: "pi",
          name: "shell",
          kind: "tool",
          title: " Run ",
          description: "Execute command",
        },
      }),
    ).toMatchObject({ title: "Agent needs permission", body: "Run - Execute command" });
    expect(
      buildAgentAttentionNotificationPayload({
        reason: "permission",
        serverId: "s",
        workspaceId: "w",
        agentId: "a",
        permissionRequest: {
          id: "p",
          provider: "pi",
          name: "shell",
          kind: "tool",
          input: { command: "ls" },
        },
      }).body,
    ).toBe('{"command":"ls"}');
    const long = "x".repeat(240);
    expect(
      buildAgentAttentionNotificationPayload({
        reason: "finished",
        serverId: "s",
        workspaceId: "w",
        agentId: "a",
        assistantMessage: long,
      }).body,
    ).toHaveLength(220);
  });
});

describe("deep links and plugin source references", () => {
  it("normalizes and rejects deep link targets", () => {
    const target = { serverId: " server/main ", agentId: " agent 1 " };
    expect(buildAgentDeepLinkRoute(target)).toBe("/h/server%2Fmain/agent/agent%201");
    const link = buildAgentDeepLink(target);
    expect(link).toBe("paseo://h/server%2Fmain/agent/agent%201");
    expect(parseAgentDeepLink(link)).toEqual({ serverId: "server/main", agentId: "agent 1" });
    expect(() => buildAgentDeepLink({ serverId: "", agentId: "a" })).toThrow("require");
    for (const input of [
      "bad",
      "https://h/s/agent/a",
      "paseo://h/s/agent/a?q=1",
      "paseo://h/s/agent/a/%ZZ",
      "paseo://h/s/nope/a",
    ]) {
      expect(parseAgentDeepLink(input)).toBeNull();
    }
  });

  it("handles portable plugin paths and display identities", () => {
    expect(parsePluginSourceReference("./repo:plugins/main")).toEqual({
      kind: "directory",
      source: "./repo",
      pluginPath: "plugins/main",
    });
    expect(parsePluginSourceReference("npm:@scope/pkg:plugins/main")).toEqual({
      kind: "managed",
      source: "npm:@scope/pkg",
      pluginPath: "plugins/main",
    });
    expect(parsePluginSourceReference("git@example.test:owner/repo.git:plugins/main")).toEqual({
      kind: "managed",
      source: "git@example.test:owner/repo.git",
      pluginPath: "plugins/main",
    });
    expect(
      parsePluginSourceReference("https://example.test/repo.git:../bad").pluginPath,
    ).toBeUndefined();
    expect(formatPluginSourceReference("owner/repo", undefined)).toBe("owner/repo");
    expect(formatPluginSourceReference("owner/repo", ".")).toBe("owner/repo:.");
    expect(() => formatPluginSourceReference("owner/repo", "../bad")).toThrow("portable path");
    expect(formatPluginIdentity({ kind: "directory", path: "/tmp/plugin" })).toBe("/tmp/plugin");
    expect(
      formatPluginIdentity({ kind: "npm", packageName: "@acme/plugin", pluginPath: "." }),
    ).toBe("npm:@acme/plugin");
    expect(
      formatPluginIdentity({
        kind: "git",
        remote: "https://example.test/repo.git",
        pluginPath: "nested",
      }),
    ).toBe("git:https://example.test/repo.git:nested");
    expect(
      formatPluginIdentity({
        kind: "git",
        remote: "r",
        pluginPath: ".",
        registry: { url: "https://registry.example/plugins", id: "acme/x" },
      }),
    ).toBe("registry.example/acme/x");
    expect(
      formatPluginInstallation({
        identity: { kind: "git", remote: "r", pluginPath: "." },
        currentRevision: "1234567890abcdef",
      }),
    ).toBe("git:r · 1234567890ab");
    expect(
      formatPluginInstallation({ identity: { kind: "npm", packageName: "x", pluginPath: "." } }),
    ).toBe("npm:x");
  });
});
