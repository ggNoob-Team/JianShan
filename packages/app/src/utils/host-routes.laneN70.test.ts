import { describe, expect, it } from "vitest";
import {
  buildHostAgentDetailRoute,
  buildHostQuickInputRoute,
  buildHostWorkspaceOpenRoute,
  buildHostWorkspaceRoute,
  buildNewWorkspaceRoute,
  buildProjectSettingsRoute,
  decodeFilePathFromPathSegment,
  decodeWorkspaceIdFromPathSegment,
  encodeFilePathForPathSegment,
  encodeWorkspaceIdForPathSegment,
  getHostWorkspaceOpenParamFromPathname,
  isHostSectionSlug,
  isSettingsSectionSlug,
  normalizeHostSectionSlug,
  normalizeProjectSettingsRouteId,
  parseHostAgentRouteFromPathname,
  parseHostWorkspaceOpenIntentFromPathname,
  parseHostWorkspaceRouteFromPathname,
  parseServerIdFromPathname,
  parseWorkspaceOpenIntent,
  resolveKnownHostRoute,
  stripHostWorkspaceRouteEchoSearch,
} from "./host-routes";

describe("host workspace intent routes", () => {
  it("accepts supported intents and rejects malformed or unknown values", () => {
    expect(parseWorkspaceOpenIntent(" agent: agent-1 ")).toEqual({
      kind: "agent",
      agentId: "agent-1",
    });
    expect(parseWorkspaceOpenIntent("terminal:term-1")).toEqual({
      kind: "terminal",
      terminalId: "term-1",
    });
    expect(parseWorkspaceOpenIntent("draft:draft-1")).toEqual({
      kind: "draft",
      draftId: "draft-1",
    });
    expect(parseWorkspaceOpenIntent(`file:${encodeFilePathForPathSegment("src/app.ts")}`)).toEqual({
      kind: "file",
      path: "src/app.ts",
    });
    expect(
      parseWorkspaceOpenIntent(`setup:${encodeWorkspaceIdForPathSegment("workspace/1")}`),
    ).toEqual({
      kind: "setup",
      workspaceId: "workspace/1",
    });
    expect(parseWorkspaceOpenIntent(null)).toBeNull();
    expect(parseWorkspaceOpenIntent("agent:")).toBeNull();
    expect(parseWorkspaceOpenIntent("unsupported:value")).toBeNull();
    expect(parseWorkspaceOpenIntent("file:not-base64")).toBeNull();
  });

  it("reads only valid open parameters and ignores search/hash noise", () => {
    const route = "/h/server/workspace/workspace-1?foo=1&open=agent%3Aagent-1#details";
    expect(getHostWorkspaceOpenParamFromPathname(route)).toBe("agent:agent-1");
    expect(parseHostWorkspaceOpenIntentFromPathname(route)).toEqual({
      kind: "agent",
      agentId: "agent-1",
    });
    expect(
      getHostWorkspaceOpenParamFromPathname("/h/server/workspace/workspace-1?open=bad:value"),
    ).toBeNull();
    expect(
      parseHostWorkspaceOpenIntentFromPathname("/h/server/workspace/workspace-1#open=agent%3Aa"),
    ).toBeNull();
  });
});

describe("host route encoding and parsing", () => {
  it("round-trips safe, opaque, and legacy path-shaped workspace ids", () => {
    expect(encodeWorkspaceIdForPathSegment("workspace-1")).toBe("workspace-1");
    const opaque = encodeWorkspaceIdForPathSegment("team/setup:id#1");
    expect(opaque.startsWith("b64_")).toBe(true);
    expect(decodeWorkspaceIdFromPathSegment(opaque)).toBe("team/setup:id#1");
    expect(decodeWorkspaceIdFromPathSegment("L3RtcC9yZXBv")).toBe("/tmp/repo");
    expect(decodeWorkspaceIdFromPathSegment("%E0%A4%A")).toBe("%E0%A4%A");
    expect(decodeWorkspaceIdFromPathSegment("   ")).toBeNull();
  });

  it("round-trips file paths and rejects invalid encoded payloads", () => {
    const encoded = encodeFilePathForPathSegment("/tmp/项目/app.ts");
    expect(decodeFilePathFromPathSegment(encoded)).toBe("/tmp/项目/app.ts");
    expect(encodeFilePathForPathSegment("  ")).toBe("");
    expect(decodeFilePathFromPathSegment("not-valid-base64%%%")).toBeNull();
  });

  it("parses host routes without allowing query or hash text into identities", () => {
    expect(parseServerIdFromPathname("/h/host%20one/workspace/id?serverId=other#x")).toBe(
      "host one",
    );
    expect(parseHostAgentRouteFromPathname("/h/host%20one/agent/agent%2F1?open=x")).toEqual({
      serverId: "host one",
      agentId: "agent/1",
    });
    expect(parseHostWorkspaceRouteFromPathname("/h/host/workspace/b64_L3RtcC9yZXBv/")).toEqual({
      serverId: "host",
      workspaceId: "/tmp/repo",
    });
    expect(parseServerIdFromPathname("/settings")).toBeNull();
    expect(parseHostAgentRouteFromPathname("/h/host/agent/")).toBeNull();
    expect(parseHostWorkspaceRouteFromPathname("/h/host/workspace/")).toBeNull();
  });
});

describe("host route builders and redirects", () => {
  it("builds workspace and agent routes that parse back to the same intent", () => {
    const workspace = buildHostWorkspaceRoute("host one", "team/setup:id");
    expect(parseHostWorkspaceRouteFromPathname(workspace)).toEqual({
      serverId: "host one",
      workspaceId: "team/setup:id",
    });
    const open = buildHostWorkspaceOpenRoute(
      "host one",
      "team/setup:id",
      `file:${encodeFilePathForPathSegment("src/app.ts")}`,
    );
    expect(parseHostWorkspaceOpenIntentFromPathname(open)).toEqual({
      kind: "file",
      path: "src/app.ts",
    });
    const agent = buildHostAgentDetailRoute("host one", "agent/1");
    expect(parseHostAgentRouteFromPathname(agent)).toEqual({
      serverId: "host one",
      agentId: "agent/1",
    });
    expect(buildHostAgentDetailRoute("host one", "agent-1", "workspace-1")).toBe(
      "/h/host%20one/workspace/workspace-1?open=agent%3Aagent-1",
    );
    expect(buildHostWorkspaceRoute("", "workspace")).toBe("/");
    expect(buildHostWorkspaceOpenRoute("host", "workspace", "  ")).toBe(
      "/h/host/workspace/workspace",
    );
  });

  it("normalizes echo query parameters while preserving unrelated state and fragments", () => {
    expect(
      stripHostWorkspaceRouteEchoSearch(
        "/h/host/workspace/workspace-1?serverId=host&workspaceId=workspace-1&pop=true&tab=chat#focus",
      ),
    ).toBe("/h/host/workspace/workspace-1?tab=chat#focus");
    const untouched = "/h/host/workspace/workspace-1?serverId=other#focus";
    expect(stripHostWorkspaceRouteEchoSearch(untouched)).toBe(untouched);
  });

  it("encodes new workspace options and resolves removed hosts", () => {
    expect(
      buildNewWorkspaceRoute({
        serverId: "host one",
        sourceDirectory: "/tmp/repo",
        displayName: "My repo",
        projectId: "project/1",
        draftId: "draft 1",
      }),
    ).toBe(
      "/new?serverId=host+one&dir=%2Ftmp%2Frepo&name=My+repo&projectId=project%2F1&draftId=draft+1",
    );
    expect(resolveKnownHostRoute({ routeServerId: "host", hosts: [{ serverId: "host" }] })).toEqual(
      {
        kind: "render",
      },
    );
    expect(
      resolveKnownHostRoute({ routeServerId: "removed", hosts: [{ serverId: "host" }] }),
    ).toEqual({
      kind: "redirect",
      href: "/new?serverId=host",
    });
    expect(resolveKnownHostRoute({ routeServerId: "removed", hosts: [] })).toEqual({
      kind: "redirect",
      href: "/welcome",
    });
  });

  it("keeps section aliases and rejects empty project settings ids", () => {
    expect(isSettingsSectionSlug("admin")).toBe(true);
    expect(isSettingsSectionSlug("daemon")).toBe(false);
    expect(isHostSectionSlug("plugins")).toBe(true);
    expect(normalizeHostSectionSlug("orchestration")).toBe("tools");
    expect(normalizeHostSectionSlug("unknown")).toBeNull();
    expect(normalizeProjectSettingsRouteId(["project-1", "ignored"])).toBe("project-1");
    expect(normalizeProjectSettingsRouteId(undefined)).toBe("");
    expect(() => buildProjectSettingsRoute("", "project")).toThrow(
      "requires a serverId and projectId",
    );
    expect(buildHostQuickInputRoute("host")).toBe("/h/host/quick-input");
  });
});
