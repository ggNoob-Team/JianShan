import { describe, expect, test } from "vitest";
import {
  buildServiceTunnelExposureId,
  buildServiceTunnelSlug,
  parseServiceTunnelExposureId,
  toWorkspaceScriptTunnel,
} from "./tunnels/service-tunnels.js";

describe("service tunnel route projection", () => {
  test("normalizes labels, omits default branches, and caps long slugs deterministically", () => {
    expect(buildServiceTunnelExposureId("workspace:a", "dev:web")).toBe(
      "service:workspace:a:dev:web",
    );
    expect(parseServiceTunnelExposureId("service:workspace:a:dev:web")).toEqual({
      workspaceId: "workspace",
      scriptName: "a:dev:web",
    });
    expect(parseServiceTunnelExposureId("tun_123")).toBeNull();
    expect(parseServiceTunnelExposureId("service:missing")).toBeNull();
    expect(parseServiceTunnelExposureId("service::web")).toBeNull();
    expect(parseServiceTunnelExposureId("service:workspace:")).toBeNull();

    expect(
      buildServiceTunnelSlug({
        scriptName: "Web Server!",
        branchName: "Résumé / API",
        projectName: "My App",
      }),
    ).toBe("web-server--resume-api--my-app");
    expect(
      buildServiceTunnelSlug({ scriptName: "api", branchName: "main", projectName: "paseo" }),
    ).toBe("api--paseo");
    expect(
      buildServiceTunnelSlug({ scriptName: "api", branchName: null, projectName: "paseo" }),
    ).toBe("api--paseo");
    const long = buildServiceTunnelSlug({
      scriptName: "service".repeat(20),
      branchName: "feature/" + "very-long-branch-".repeat(10),
      projectName: "project".repeat(20),
    });
    expect(long.length).toBeLessThanOrEqual(63);
    expect(long).toMatch(/^[a-z0-9-]+--[0-9a-f]{8}$/);
  });

  test("projects a tunnel exposure into the workspace script contract and preserves malformed input boundaries", () => {
    const exposure = {
      id: "service:workspace:web",
      providerId: "provider",
      target: { host: "127.0.0.1", port: 3000, label: "web", slug: "web--paseo" },
      state: "ready" as const,
      url: "https://offline.test",
      stability: "ephemeral" as const,
      detail: "connected",
      error: null,
      createdAt: "2026-12-29T00:00:00.000Z",
      updatedAt: "2026-12-29T00:00:00.000Z",
    };
    expect(toWorkspaceScriptTunnel(exposure)).toEqual({
      exposureId: exposure.id,
      providerId: "provider",
      state: "ready",
      url: "https://offline.test",
      stability: "ephemeral",
      detail: "connected",
      error: null,
    });
    expect(parseServiceTunnelExposureId("service")).toBeNull();
    expect(parseServiceTunnelExposureId("service:")).toBeNull();
    expect(parseServiceTunnelExposureId("service::")).toBeNull();
  });
});
