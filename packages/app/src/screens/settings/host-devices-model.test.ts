import { describe, expect, it } from "vitest";
import type { HostDeviceSummary } from "@getpaseo/protocol/hosts";
import { resolveHostDevicePresentation } from "./host-devices-model";

function device(
  status: HostDeviceSummary["status"],
  activeAgentCount = 0,
  activeControlSessionCount = 0,
  activityKnown = true,
): HostDeviceSummary {
  return {
    registrationId: `hst_${status}`,
    serverId: `srv_${status}`,
    sourceKey: `srv_${status}`,
    name: `${status} device`,
    status,
    activityKnown,
    activeAgentCount,
    activeControlSessionCount,
    lastOnlineAt: null,
    error: null,
  };
}

describe("host device presentation", () => {
  it("shows a reachable daemon as online and idle when no activity exists", () => {
    expect(resolveHostDevicePresentation(device("online"))).toEqual({
      connectivity: "online",
      background: "idle",
    });
  });

  it("marks background activity when an Agent is active", () => {
    expect(resolveHostDevicePresentation(device("online", 1, 0))).toEqual({
      connectivity: "online",
      background: "running",
    });
  });

  it("marks background activity when a control session is active", () => {
    expect(resolveHostDevicePresentation(device("online", 0, 1))).toEqual({
      connectivity: "online",
      background: "running",
    });
  });

  it("shows an unreachable daemon as offline and not running", () => {
    expect(resolveHostDevicePresentation(device("offline", 1, 1))).toEqual({
      connectivity: "offline",
      background: "stopped",
    });
  });

  it("keeps background activity unknown while the daemon is connecting or activity is unavailable", () => {
    expect(resolveHostDevicePresentation(device("connecting", 0, 0, false))).toEqual({
      connectivity: "connecting",
      background: "unknown",
    });
    expect(resolveHostDevicePresentation(device("online", 0, 0, false))).toEqual({
      connectivity: "online",
      background: "unknown",
    });
  });
});
