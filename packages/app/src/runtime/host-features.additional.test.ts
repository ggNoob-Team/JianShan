import { describe, expect, it } from "vitest";
import type { DaemonServerInfo } from "@/stores/session-store";
import type { HostFeatureSessionState } from "./host-features";
import { hostSupportsFeature, selectHostFeature } from "./host-features";

function serverInfo(features: NonNullable<DaemonServerInfo["features"]>): DaemonServerInfo {
  return { serverId: "server-1", hostname: "test", version: "0.0.0", features };
}

describe("host feature availability", () => {
  it("requires an explicit true feature flag", () => {
    expect(hostSupportsFeature(null, "workspaceLabels")).toBe(false);
    expect(hostSupportsFeature(serverInfo({}), "workspaceLabels")).toBe(false);
    expect(hostSupportsFeature(serverInfo({ workspaceLabels: false }), "workspaceLabels")).toBe(
      false,
    );
    expect(hostSupportsFeature(serverInfo({ workspaceLabels: true }), "workspaceLabels")).toBe(
      true,
    );
  });

  it("selects a disconnected or unknown session as unavailable", () => {
    const state: HostFeatureSessionState = {
      sessions: {
        online: { serverInfo: serverInfo({ workspaceLabels: true }) },
        old: { serverInfo: serverInfo({ workspaceLabels: false }) },
      },
    };

    expect(selectHostFeature(state, "online", "workspaceLabels")).toBe(true);
    expect(selectHostFeature(state, "old", "workspaceLabels")).toBe(false);
    expect(selectHostFeature(state, "missing", "workspaceLabels")).toBe(false);
  });
});
